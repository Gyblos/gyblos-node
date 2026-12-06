import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { SOLANA_MAINNET_CAIP2 } from '@x402/svm';

import { PROTOCOL_FEE } from '@gyblos/config';
import { batchSessionPathsIn } from '@gyblos/config/home-payments';
import { MAINNET_GYBLOS_TREASURY } from '@gyblos/config/network';
import {
  batchSessionObserver,
  openBatchBuyerBackend,
  openBatchSellerBackend,
} from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  SESSION_STATES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { nativeVm } from '../support/paid-native-vm';
import { sessionNativeRpc } from '../support/session-native-rpc';

void test('warm paid predispatch records chain reads', {}, async (t) => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const vm = await nativeVm(() => now, SOLANA_MAINNET_CAIP2, {
    treasury: MAINNET_GYBLOS_TREASURY,
    usdc: true,
  });
  const local = sessionNativeRpc(vm);
  const root = await mkdtemp(join(tmpdir(), 'gyb-warm-predispatch-'));
  const terms: PaymentSessionTerms = {
    buyer: vm.payer.address,
    buyerNodeId: '12'.repeat(32),
    owner: vm.seller.address,
    sellerNodeId: '34'.repeat(32),
    network: vm.network,
    mint: vm.mint.address,
    payTo: vm.seller.address,
    feePayer: vm.feePayer.address,
    authorizer: vm.authorizer.address,
    treasury: MAINNET_GYBLOS_TREASURY,
    protocolFeeBps: PROTOCOL_FEE.bps,
    depositAtomic: '20000',
    expiresAt: now + 3_600_000,
    withdrawDelaySeconds: 900,
  };
  const buyerPaths = batchSessionPathsIn({ GYBLOS_HOME: root }, 'buyer');
  const sellerPaths = batchSessionPathsIn({ GYBLOS_HOME: root }, 'seller');
  const common = {
    rpcUrl: 'http://127.0.0.1:9',
    rpc: local.rpc,
    now: () => now,
  };
  const buyerBackend = openBatchBuyerBackend({
    ...common,
    paths: buyerPaths,
    payer: vm.payer,
  });
  const sellerBackend = openBatchSellerBackend({
    ...common,
    paths: sellerPaths,
    feePayer: vm.feePayer,
    authorizer: vm.authorizer,
    signer: vm.signer,
  });
  const buyer = await buyerBackend.create(terms);
  t.after(buyer.dispose);
  const payload = await buyer.open();
  const seller = await sellerBackend.create(terms, payload);
  let sellerOpen = true;
  t.after(async () => {
    if (sellerOpen) await seller.dispose();
  });
  const opened = await seller.open(payload);
  const signal = () => new AbortController().signal;
  assert.equal(
    await buyer.openingRecovery?.status(signal()),
    OPENING_STATUS.PRESENT,
  );
  const statusObserver = batchSessionObserver({
    ...common,
    terms,
    paths: buyerPaths,
  });
  const checkReusableChannel = async () => {
    assert.equal(
      await statusObserver.status(opened.channelId, signal()),
      SESSION_STATES.OPEN,
    );
  };
  await checkReusableChannel();
  await rm(buyerPaths.scan, { force: true });
  local.calls.length = 0;
  const measure = async (label: string, work: () => Promise<void>) => {
    local.calls.length = 0;
    const started = performance.now();
    await work();
    const measurement = {
      label,
      calls: [...local.calls],
      count: local.calls.length,
      ms: performance.now() - started,
    };
    console.log(`WARM_MEASURE ${JSON.stringify(measurement)}`);
    return measurement;
  };
  const reconcileOnly = await measure('reconcile-only', async () => {
    assert.equal(await buyerBackend.observe(opened.channelId), undefined);
  });
  const chainOnly = await measure('chain-only-predispatch', async () => {
    await checkReusableChannel();
    assert.equal(await buyerBackend.observe(opened.channelId), undefined);
    await checkReusableChannel();
  });
  assert.deepEqual(reconcileOnly.calls, [
    'getGenesisHash',
    'getEpochInfo',
    'getSignaturesForAddress',
    'getTransaction',
    'getTransaction',
  ]);
  assert.deepEqual(chainOnly.calls, [
    'getGenesisHash',
    'getEpochInfo',
    'getAccountInfo',
    'getGenesisHash',
    'getEpochInfo',
    'getTransaction',
    'getSignaturesForAddress',
    'getGenesisHash',
    'getEpochInfo',
    'getAccountInfo',
  ]);
  const warmed = await measure('warmed-reconcile-only', async () => {
    assert.equal(await buyerBackend.observe(opened.channelId), undefined);
  });
  assert.deepEqual(warmed.calls, [
    'getGenesisHash',
    'getEpochInfo',
    'getTransaction',
    'getSignaturesForAddress',
  ]);
  const freshObserver = batchSessionObserver({
    ...common,
    terms,
    paths: buyerPaths,
  });
  const persisted = await measure('persisted-scan-fresh-observer', async () => {
    assert.equal(await freshObserver.settlement(opened.channelId), undefined);
  });
  assert.deepEqual(persisted.calls, [
    'getGenesisHash',
    'getEpochInfo',
    'getTransaction',
    'getSignaturesForAddress',
  ]);
  const freshStatus = batchSessionObserver({
    ...common,
    terms,
    paths: buyerPaths,
  });
  assert.equal(
    await freshStatus.status(opened.channelId, signal()),
    SESSION_STATES.OPEN,
  );
  const settled = await seller.close();
  await seller.dispose();
  sellerOpen = false;
  local.missingTransaction(settled.transaction, true);
  await assert.rejects(freshObserver.settlement(opened.channelId));
  const restarted = batchSessionObserver({
    ...common,
    terms,
    paths: buyerPaths,
  });
  await assert.rejects(restarted.settlement(opened.channelId));
  local.missingTransaction(settled.transaction, false);
  const detected = await measure('settlement-after-checkpoint', async () => {
    assert.deepEqual(await freshObserver.settlement(opened.channelId), settled);
  });
  assert.deepEqual(detected.calls, [
    'getGenesisHash',
    'getEpochInfo',
    'getTransaction',
    'getSignaturesForAddress',
    'getTransaction',
  ]);
  const checkpointText = await readFile(buyerPaths.scan, 'utf8');
  const checkpoint = JSON.parse(checkpointText);
  checkpoint.openingTransaction = '1'.repeat(80);
  await writeFile(buyerPaths.scan, JSON.stringify(checkpoint));
  const invalidSignature = batchSessionObserver({
    ...common,
    terms,
    paths: buyerPaths,
  });
  assert.deepEqual(
    await invalidSignature.settlement(opened.channelId),
    settled,
  );
  await writeFile(buyerPaths.scan, '{');
  const corrupt = batchSessionObserver({
    ...common,
    terms,
    paths: buyerPaths,
  });
  assert.deepEqual(await corrupt.settlement(opened.channelId), settled);
  assert.equal(
    (await readFile(buyerPaths.scan, 'utf8')).startsWith('{"version":1'),
    false,
  );
});
