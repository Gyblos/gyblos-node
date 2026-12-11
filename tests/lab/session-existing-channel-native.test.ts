import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { SOLANA_MAINNET_CAIP2 } from '@x402/svm';

import { PROTOCOL_FEE } from '@gyblos/config';
import { batchSessionPathsIn } from '@gyblos/config/home-payments';
import { MAINNET_GYBLOS_TREASURY } from '@gyblos/config/network';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionManager } from '@gyblos/node/buyer-session';
import { startSellerSessions } from '@gyblos/node/seller-sessions';
import {
  inspectBatchSession,
  openBatchBuyerBackend,
  openBatchSellerBackend,
} from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchOfferFixture } from '../support/batch-iroh-offer';
import { batchLoopback } from '../support/batch-loopback';
import { nativeVm } from '../support/paid-native-vm';
import { sessionNativeRpc } from '../support/session-native-rpc';

const LIFETIME_MS = 3_600_000;

async function nativePair(t: TestContext) {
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
  const root = await mkdtemp(join(tmpdir(), 'gyb-existing-channel-'));
  const closers: (() => Promise<unknown>)[] = [];
  t.after(async () => {
    const failures: unknown[] = [];
    for (const close of closers.reverse())
      await close().catch((error: unknown) => failures.push(error));
    await rm(root, { recursive: true, force: true }).catch((error: unknown) =>
      failures.push(error),
    );
    if (failures.length === 1) throw failures[0];
    if (failures.length)
      throw new AggregateError(failures, 'Native test teardown failed');
  });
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
    depositAtomic: '20000',
    expiresAt: now + LIFETIME_MS,
    withdrawDelaySeconds: 900,
  };
  const buyerPaths = batchSessionPathsIn(
    { GYBLOS_HOME: root },
    P2P_ROLES.BUYER,
  );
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
  const offers = await batchOfferFixture(terms, vm.seller, () => now);
  const seller = await startSellerSessions({
    buyerNodeId: terms.buyerNodeId,
    backend: openBatchSellerBackend({
      ...common,
      paths: batchSessionPathsIn({ GYBLOS_HOME: root }, P2P_ROLES.SELLER),
      feePayer: vm.feePayer,
      authorizer: vm.authorizer,
      signer: vm.signer,
    }),
    owner: terms.owner,
    nodeId: terms.sellerNodeId,
    description: terms,
    offers: () => [offers.live],
    now: () => now,
  });
  closers.push(seller.close);
  const wire = await batchLoopback(seller.service, terms, false);
  closers.push(wire.close);
  const start = (stop = false) =>
    createBuyerSessionManager({
      endpoint: wire.endpoint,
      destination: () => wire.destination,
      policy: {
        depositAtomic: '20000',
        lifetimeMs: LIFETIME_MS,
        withdrawDelaySeconds: 900,
        ...(stop && { whenExhausted: CHANNEL_WHEN_EXHAUSTED.STOP }),
      },
      inspect: () => inspectBatchSession(buyerPaths),
      backend: async () => buyerBackend,
      meter: offers.meter,
      now: () => now,
      unresolved: async () => false,
      verify: async () => {},
    });
  const signal = () => new AbortController().signal;
  const first = start();
  closers.push(() => first.close());
  await first.execute(await offers.quote(1), offers.input, signal());
  const channelId = (await inspectBatchSession(buyerPaths))?.snapshot.channelId;
  assert.ok(channelId);
  await first.close();
  return {
    defer: (close: () => Promise<unknown>) => closers.push(close),
    vm,
    offers,
    channelId,
    signal,
    start,
    advance: (ms: number) => {
      now += ms;
      vm.time(Math.floor(now / 1_000));
    },
  };
}

for (const ending of ['settled', 'expired'] as const)
  void test(
    `a stop-mode session refuses to replace its ${ending} channel before any deposit, across restart`,
    {},
    async (t) => {
      const { defer, vm, offers, signal, start, advance } = await nativePair(t);
      let buyer = start(true);
      defer(() => buyer.close());
      await buyer.execute(await offers.quote(2), offers.input, signal());
      if (ending === 'settled') await buyer.settle(signal());
      advance(ending === 'settled' ? 1_000 : LIFETIME_MS);
      const sends = vm.sends();
      for (const index of [3, 4]) {
        await assert.rejects(
          buyer.execute(await offers.quote(index), offers.input, signal()),
          { code: SESSION_CODES.REPLACEMENT_REQUIRED },
        );
        await buyer.close();
        buyer = start(true);
      }
      assert.equal(vm.sends(), sends);
      assert.equal(offers.generations(), 2);
    },
  );
