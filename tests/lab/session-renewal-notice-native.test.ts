import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { SOLANA_MAINNET_CAIP2 } from '@x402/svm';

import { PROTOCOL_FEE } from '@gyblos/config';
import {
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import { MAINNET_GYBLOS_TREASURY } from '@gyblos/config/network';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { startSellerSessions } from '@gyblos/node/seller-sessions';
import {
  inspectBatchPool,
  openBatchBuyerBackend,
  openBatchBuyerPool,
  openBatchSellerBackend,
} from '@gyblos/payments-upto/batch-session';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';

import { batchOfferFixture } from '../support/batch-iroh-offer';
import { batchLoopback } from '../support/batch-loopback';
import { nativeVm } from '../support/paid-native-vm';
import { sessionNativeRpc } from '../support/session-native-rpc';

const DEPOSIT = '10000';
const BUDGET = '1000000';
const EXHAUSTING = { maxAtomic: '9980' };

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
  const buyerPaths = batchPoolPathsIn({ GYBLOS_HOME: root });
  const common = {
    rpcUrl: 'http://127.0.0.1:9',
    rpc: sessionNativeRpc(vm).rpc,
    now: clock,
  };
  const pool = openBatchBuyerPool({
    paths: buyerPaths,
    now: clock,
    totalDepositAtomic: BUDGET,
    backend: async (paths) => ({
      ...openBatchBuyerBackend({ ...common, paths, payer: vm.payer }),
      availableBalance: async () => BUDGET,
    }),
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
  const buyer = createBuyerSessionPool({
    endpoint: wire.endpoint,
    destination: () => wire.destination,
    policy: {
      depositAtomic: DEPOSIT,
      renewalBudgetAtomic: BUDGET,
      lifetimeMs: 3_600_000,
      withdrawDelaySeconds: 900,
    },
    inspect: () => inspectBatchPool(buyerPaths),
    pool: async () => pool,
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
  return {
    offers,
    vm,
    ask: async (signed: Awaited<ReturnType<typeof offers.quote>>) =>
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
  const first = await f.ask(await f.offers.quote(1));
  assert.equal(first.approval.continuation, undefined);
  const opened = f.vm.sends();
  f.advance(1_000);

  const slow = await f.offers.quote(2, EXHAUSTING);
  f.finishOpeningAt(slow.offer.expiresAt + 1);
  await assert.rejects(f.ask(slow), ExpiredFundedQuoteError);
  f.finishOpeningAt(undefined);
  assert.equal(f.vm.sends(), opened + 2);
  assert.equal(f.offers.generations(), 1);

  const renewed = await f.ask(await f.offers.quote(3, EXHAUSTING));
  assert.equal(f.vm.sends(), opened + 2);
  assert.deepEqual(renewed.approval.continuation, f.continuation);

  const next = await f.ask(await f.offers.quote(4));
  assert.equal(next.approval.continuation, undefined);
});
