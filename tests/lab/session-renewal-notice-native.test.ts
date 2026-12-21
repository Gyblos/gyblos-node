import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { SOLANA_MAINNET_CAIP2 } from '@x402/svm';

import { PROTOCOL_FEE } from '@gyblos/config';
import { batchSessionPathsIn } from '@gyblos/config/home-payments';
import { MAINNET_GYBLOS_TREASURY } from '@gyblos/config/network';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { createBuyerSessionManager } from '@gyblos/node/buyer-session';
import { startSellerSessions } from '@gyblos/node/seller-sessions';
import {
  inspectBatchSession,
  openBatchBuyerBackend,
  openBatchSellerBackend,
} from '@gyblos/payments-upto/batch-session';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';

import { batchOfferFixture } from '../support/batch-iroh-offer';
import { batchLoopback } from '../support/batch-loopback';
import { nativeVm } from '../support/paid-native-vm';
import { sessionNativeRpc } from '../support/session-native-rpc';

const DEPOSIT = '10000';

async function renewalFixture(t: TestContext) {
  let now = 1_800_000_000_000;
  let openedAt: number | undefined;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const clock = () => now;
  const vm = await nativeVm(clock, SOLANA_MAINNET_CAIP2, {
    treasury: MAINNET_GYBLOS_TREASURY,
    usdc: true,
  });
  const root = await mkdtemp(join(tmpdir(), 'gyb-renewal-notice-'));
  const terms = {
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
    depositAtomic: DEPOSIT,
    expiresAt: now + 3_600_000,
    withdrawDelaySeconds: 900,
  };
  const buyerPaths = batchSessionPathsIn({ GYBLOS_HOME: root }, 'buyer');
  const common = {
    rpcUrl: 'http://127.0.0.1:9',
    rpc: sessionNativeRpc(vm).rpc,
    now: clock,
  };
  const backend = openBatchBuyerBackend({
    ...common,
    paths: buyerPaths,
    payer: vm.payer,
  });
  const offers = await batchOfferFixture(terms, vm.seller, clock);
  const seller = await startSellerSessions({
    buyerNodeId: terms.buyerNodeId,
    backend: openBatchSellerBackend({
      ...common,
      paths: batchSessionPathsIn({ GYBLOS_HOME: root }, 'seller'),
      feePayer: vm.feePayer,
      authorizer: vm.authorizer,
      signer: vm.signer,
    }),
    owner: terms.owner,
    nodeId: terms.sellerNodeId,
    description: terms,
    offers: () => [offers.live],
    now: clock,
  });
  const wire = await batchLoopback(
    {
      ...seller.service,
      exchange: async (...args) => {
        const response = await seller.service.exchange(...args);
        if (args[0].method === BATCH_METHODS.OPEN && openedAt !== undefined)
          now = openedAt;
        return response;
      },
    },
    terms,
  );
  const buyer = createBuyerSessionManager({
    endpoint: wire.endpoint,
    destination: () => wire.destination,
    policy: {
      depositAtomic: DEPOSIT,
      lifetimeMs: 3_600_000,
      withdrawDelaySeconds: 900,
    },
    inspect: () => inspectBatchSession(buyerPaths),
    backend: async () => backend,
    meter: offers.meter,
    now: clock,
    unresolved: async () => false,
    verify: async () => {},
  });
  t.after(async () => {
    await buyer.close();
    await wire.close();
    await seller.close();
    await rm(root, { recursive: true, force: true });
  });
  const quote = (index: number) => offers.quote(index);
  return {
    buyer,
    offers,
    quote,
    vm,
    ask: async (signed: Awaited<ReturnType<typeof quote>>) =>
      buyer.execute(signed, offers.input, new AbortController().signal),
    advance: (ms: number) => {
      now += ms;
    },
    finishOpeningAt: (time: number | undefined) => {
      openedAt = time;
    },
    continuation: {
      depositAtomic: DEPOSIT,
      sellerNodeId: terms.sellerNodeId,
    },
  };
}

void test('a renewal whose quote expires while the replacement opens reports its new deposit on the re-quoted reply, once', async (t) => {
  const f = await renewalFixture(t);
  const first = await f.ask(await f.quote(1));
  assert.equal(first.approval.continuation, undefined);
  await f.buyer.settle(new AbortController().signal);
  const settled = f.vm.sends();
  f.advance(1_000);

  const slow = await f.quote(2);
  f.finishOpeningAt(slow.offer.expiresAt + 1);
  await assert.rejects(f.ask(slow), ExpiredFundedQuoteError);
  f.finishOpeningAt(undefined);
  assert.equal(f.vm.sends(), settled + 1);
  assert.equal(f.offers.generations(), 1);

  const renewed = await f.ask(await f.quote(3));
  assert.equal(f.vm.sends(), settled + 1);
  assert.deepEqual(renewed.approval.continuation, f.continuation);

  const next = await f.ask(await f.quote(4));
  assert.equal(next.approval.continuation, undefined);
});
