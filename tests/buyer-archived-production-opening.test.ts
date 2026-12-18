import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import {
  openBatchBuyerBackend,
  openBatchBuyerPool,
  recoverBatchPool,
} from '@gyblos/payments-upto/batch-session';
import { OPENING_STATUS } from '@gyblos/protocol/payment-session';

import { batchNativeFinancial } from './support/batch-native';
import { sessionNativeRpc } from './support/session-native-rpc';

const REQUEST_ID = '11'.repeat(16);
const OFFLINE_RPC_URL = 'http://127.0.0.1:9';
const PENDING_SENT = 'gyblos:opening:sent';
const PENDING_ABSENT = 'gyblos:opening:absent';

type Endpoint = Record<string, unknown>;

async function productionRig(t: TestContext) {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const financial = await batchNativeFinancial(() => now, {
    buyerNodeId: '12'.repeat(32),
    sellerNodeId: '34'.repeat(32),
  });
  const seller = financial.seller();
  let sellerOpen = true;
  t.after(() => (sellerOpen ? seller.dispose() : undefined));
  await financial.buyer.dispose();
  const local = sessionNativeRpc(financial.vm);
  let endpoint: Endpoint = {};
  const rpc = new Proxy(local.rpc, {
    get: (target, name) =>
      typeof name === 'string' && Object.hasOwn(endpoint, name)
        ? endpoint[name]
        : Reflect.get(target, name),
  });
  const poolPaths = batchPoolPathsIn({ GYBLOS_HOME: financial.root });
  const pool = await openBatchBuyerPool({
    paths: poolPaths,
    totalDepositAtomic: financial.terms.depositAtomic,
    now: () => now,
    backend: async (paths) =>
      openBatchBuyerBackend({
        paths,
        rpcUrl: OFFLINE_RPC_URL,
        rpc,
        payer: financial.vm.payer,
        now: () => now,
      }),
  });
  const honest: Endpoint = {};
  return {
    financial,
    pool,
    poolPaths,
    terms: financial.terms,
    honest,
    async land(payload: string) {
      await seller.open(payload);
      sellerOpen = false;
      await seller.dispose();
    },
    setEndpoint(next: Endpoint) {
      endpoint = next;
    },
    lying(): Endpoint {
      return {
        getSignaturesForAddress: () => ({ send: async () => [] }),
        getTransaction: () => ({ send: async () => null }),
        getAccountInfo: () => ({
          send: async () => ({
            context: { slot: financial.vm.slot() },
            value: null,
          }),
        }),
        isBlockhashValid: () => ({
          send: async () => ({
            context: { slot: financial.vm.slot() },
            value: false,
          }),
        }),
      };
    },
    notYetVisible(): Endpoint {
      return {
        getAccountInfo: () => ({
          send: async () => ({
            context: { slot: financial.vm.slot() },
            value: null,
          }),
        }),
        isBlockhashValid: () => ({
          send: async () => ({
            context: { slot: financial.vm.slot() },
            value: true,
          }),
        }),
      };
    },
    read: async () =>
      JSON.parse(
        await readFile(
          batchPoolChannelPaths(poolPaths, financial.terms.sellerNodeId).state,
          'utf8',
        ),
      ),
    recover: () =>
      recoverBatchPool({
        paths: poolPaths,
        payer: financial.vm.payer,
        rpcUrl: OFFLINE_RPC_URL,
        rpc,
        now: () => now,
      }),
    grace() {
      now += (financial.terms.withdrawDelaySeconds + 10) * 1000;
      financial.vm.time(now / 1000);
    },
  };
}

type Rig = Awaited<ReturnType<typeof productionRig>>;

async function openedBuyer(rig: Rig) {
  const { terms } = rig;
  await rig.pool.allocate(terms);
  await rig.pool.begin(terms.sellerNodeId, REQUEST_ID);
  const backend = await rig.pool.backend(terms.sellerNodeId);
  return backend.create(terms);
}

async function released(
  rig: Rig,
  buyer: Awaited<ReturnType<typeof openedBuyer>>,
) {
  const channelId = (await rig.read()).channelId;
  await buyer.dispose();
  const record = await rig.read();
  assert.deepEqual(Object.keys(record.pending).sort(), [
    PENDING_ABSENT,
    PENDING_SENT,
  ]);
  assert.equal(record.pending[PENDING_SENT], channelId);
  assert.equal(
    await rig.pool.resolve(rig.terms.sellerNodeId, undefined, channelId),
    true,
  );
  return channelId;
}

async function archivedThenRefundedOnce(rig: Rig, channelId: string) {
  const { terms } = rig;
  const next = { ...terms, expiresAt: terms.expiresAt + 1000 };
  await rig.pool.allocate(next);
  await rig.pool.dispose();
  rig.setEndpoint(rig.honest);
  const before = await rig.financial.vm.balance(terms.buyer);
  const first = (await rig.recover()).find(
    (result) => result.channelId === channelId,
  );
  assert.ok(first, 'the archived first channel is a recovery target');
  assert.equal(first.failure, null);
  assert.notEqual(first.notCreated, true);
  rig.grace();
  const closed = (await rig.recover()).find(
    (result) => result.channelId === channelId,
  );
  assert.ok(closed, 'the archived first channel is still a recovery target');
  assert.equal(closed.failure, null);
  assert.equal(closed.settlement, null);
  rig.grace();
  const second = (await rig.recover()).find(
    (result) => result.channelId === channelId,
  );
  assert.ok(second, 'the archived first channel is still a recovery target');
  assert.equal(second.failure, null);
  assert.equal(second.settlement?.refundedAtomic, terms.depositAtomic);
  assert.equal(
    (await rig.financial.vm.balance(terms.buyer)) - before,
    BigInt(terms.depositAtomic),
  );
  const sends = rig.financial.vm.sends();
  await rig.recover();
  assert.equal(
    (await rig.financial.vm.balance(terms.buyer)) - before,
    BigInt(terms.depositAtomic),
  );
  assert.equal(rig.financial.vm.sends(), sends);
}

void test('a deposit whose reply was lost after it reached the chain is released once the endpoint proves it absent, and refunded once after its archived generation is recovered', async (t) => {
  const rig = await productionRig(t);
  const buyer = await openedBuyer(rig);
  const payload = await buyer.open();
  assert.equal(await buyer.openingRecovery!.claim(), true);
  await rig.land(payload);
  rig.setEndpoint(rig.lying());
  rig.financial.vm.expire();
  assert.equal(
    await buyer.openingRecovery!.status(new AbortController().signal),
    OPENING_STATUS.ABSENT,
  );
  const channelId = await released(rig, buyer);
  await archivedThenRefundedOnce(rig, channelId);
});

void test('a deposit that reached the chain while its confirmation was pending is released once the endpoint proves it absent, and refunded once after its archived generation is recovered', async (t) => {
  const rig = await productionRig(t);
  const buyer = await openedBuyer(rig);
  const payload = await buyer.open();
  assert.equal(await buyer.openingRecovery!.claim(), true);
  await rig.land(payload);
  rig.setEndpoint(rig.notYetVisible());
  assert.equal(
    await buyer.openingRecovery!.status(new AbortController().signal),
    OPENING_STATUS.UNKNOWN,
  );
  rig.setEndpoint(rig.lying());
  rig.financial.vm.expire();
  assert.equal(
    await buyer.openingRecovery!.status(new AbortController().signal),
    OPENING_STATUS.ABSENT,
  );
  const channelId = await released(rig, buyer);
  await archivedThenRefundedOnce(rig, channelId);
});
