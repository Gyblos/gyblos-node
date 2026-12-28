import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  reconciledEligibility,
  type ReleaseOpening,
} from '@gyblos/buyer/channel-observer';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  inspectBatchSession,
  openBatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { batchNativeFinancial } from './support/batch-native';
import { multisellerLoopback } from './support/multiseller-session';
import { sessionNativeRpc } from './support/session-native-rpc';
import {
  channelPaths,
  eligibility,
  heldPool,
  neverLandedOpening,
  OFFLINE_RPC_URL,
  reconciler,
  REQUEST_ID,
  SYNTHETIC_SIGNATURE,
  unsentRig,
  withRpc,
  type Records,
  type Rpc,
} from './support/unsent-opening';

void test('a sent opening that provably never landed resolves on eligibility while the buyer holds its pool', async (t) => {
  const now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await batchNativeFinancial(() => now, {
    buyerNodeId: '12'.repeat(32),
    sellerNodeId: '34'.repeat(32),
  });
  t.after(() => rig.seller().dispose());
  const held = await heldPool(rig, now);
  t.after(() => held.dispose());
  await neverLandedOpening(rig, now, held);
  const local = sessionNativeRpc(rig.vm);
  const records: Records = [];
  const sends = rig.vm.sends();
  const balance = await rig.vm.balance(rig.terms.buyer);
  const released: string[] = [];
  const release: ReleaseOpening = async (sellerNodeId, channelId) => {
    released.push(channelId);
    return held.resolve(sellerNodeId, undefined, channelId);
  };

  const result = await eligibility(rig, now, local.rpc, records, release);

  assert.equal(result.blocker, null);
  assert.equal(released.length, 1);
  assert.equal(rig.vm.sends(), sends);
  assert.equal(await rig.vm.balance(rig.terms.buyer), balance);
  assert.deepEqual(await held.budget(), {
    committedAtomic: '0',
    availableAtomic: '1000',
  });
  const stored = await inspectBatchSession(channelPaths(rig));
  assert.equal(Reflect.get(stored!, 'notCreated'), true);
  assert.equal(records.length, 1);
  assert.equal(records[0]!.component, 'buyer-channel');
  assert.equal(records[0]!.operation, 'reconcile-opening');
  assert.equal(records[0]!.phase, 'reconcile');
  assert.equal(records[0]!.code, SESSION_CODES.OPENING_ABSENT);
  assert.equal(records[0]!.outcome, 'success');
  const serialized = JSON.stringify(records);
  assert.equal(serialized.includes(rig.terms.buyer), false);
  assert.equal(serialized.includes(rig.terms.sellerNodeId), false);

  const again = await eligibility(rig, now, local.rpc, records, release);
  assert.equal(again.blocker, null);
  assert.equal(released.length, 1);
  assert.equal(records.length, 1);
});

void test('a proven absence whose release is refused is released on the next check', async (t) => {
  const now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await batchNativeFinancial(() => now, {
    buyerNodeId: '12'.repeat(32),
    sellerNodeId: '34'.repeat(32),
  });
  t.after(() => rig.seller().dispose());
  const held = await heldPool(rig, now);
  t.after(() => held.dispose());
  await neverLandedOpening(rig, now, held);
  const local = sessionNativeRpc(rig.vm);
  let attempts = 0;
  const release: ReleaseOpening = async (sellerNodeId, channelId) => {
    attempts += 1;
    if (attempts === 1) return false;
    return held.resolve(sellerNodeId, undefined, channelId);
  };

  const first = await eligibility(rig, now, local.rpc, [], release);
  assert.equal(first.blocker, SESSION_CODES.STATUS_UNKNOWN);
  const second = await eligibility(rig, now, local.rpc, [], release);

  assert.equal(second.blocker, null);
  assert.equal(attempts, 2);
});

void test('a deposit proven never to land stops holding wallet balance before its row is released', async (t) => {
  const now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await batchNativeFinancial(() => now, {
    buyerNodeId: '12'.repeat(32),
    sellerNodeId: '34'.repeat(32),
  });
  t.after(() => rig.seller().dispose());
  const holds: (number | undefined)[] = [];
  const held = await openBatchBuyerPool({
    paths: batchPoolPathsIn({ GYBLOS_HOME: rig.root }),
    now: () => now,
    backend: async () => ({
      inspect: async () => undefined,
      create: async () => assert.fail('No replacement backend'),
      observe: async () => undefined,
      availableBalance: async (_terms, _signal, unconfirmed) => {
        holds.push(unconfirmed?.length);
        return '1000';
      },
    }),
  });
  t.after(() => held.dispose());
  await neverLandedOpening(rig, now, held);
  const spendable = () =>
    held.spendableBalance?.(
      { ...rig.terms, sellerNodeId: '56'.repeat(32) },
      new AbortController().signal,
    );
  await spendable();
  const local = sessionNativeRpc(rig.vm);
  await eligibility(rig, now, local.rpc, [], async () => false);
  await spendable();
  assert.deepEqual(holds, [1, 0]);
});

void test('an opening that cannot be proven absent stays blocked: RPC outage and a signature on the channel', async (t) => {
  const now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await batchNativeFinancial(() => now, {
    buyerNodeId: '12'.repeat(32),
    sellerNodeId: '34'.repeat(32),
  });
  t.after(() => rig.seller().dispose());
  const held = await heldPool(rig, now);
  t.after(() => held.dispose());
  await neverLandedOpening(rig, now, held);
  const local = sessionNativeRpc(rig.vm);
  const outage = (method: string) =>
    withRpc(local.rpc, {
      [method]: () => ({
        send: async () => {
          throw new Error('synthetic RPC outage');
        },
      }),
    });
  const signed = withRpc(local.rpc, {
    getSignaturesForAddress: () => ({
      send: async () => [
        {
          signature: SYNTHETIC_SIGNATURE,
          err: null,
          slot: 1n,
          memo: null,
          blockTime: null,
          confirmationStatus: 'finalized',
        },
      ],
    }),
  });
  const existing = withRpc(local.rpc, {
    getAccountInfo: (...args: Parameters<typeof local.rpc.getAccountInfo>) => ({
      send: async () => ({
        ...(await local.rpc.getAccountInfo(...args).send()),
        value: { lamports: 1n },
      }),
    }),
  });
  const records: Records = [];
  const release: ReleaseOpening = async () =>
    assert.fail('An uncertain opening is never released');

  for (const rpc of [
    outage('getSignaturesForAddress'),
    outage('getAccountInfo'),
    signed,
    existing,
  ] as Rpc[]) {
    const result = await eligibility(rig, now, rpc, records, release);
    assert.equal(result.blocker, SESSION_CODES.STATUS_UNKNOWN);
    const stored = await inspectBatchSession(channelPaths(rig));
    assert.equal(Reflect.get(stored!, 'notCreated'), undefined);
    assert.equal(stored!.openingPending, true);
  }
  assert.deepEqual(
    records.slice(2).map(({ code }) => code),
    [SESSION_CODES.UNVERIFIED, SESSION_CODES.UNVERIFIED],
  );
  assert.equal(records.length, 4);
  for (const record of records) {
    assert.equal(record.phase, 'reconcile');
    assert.equal(record.outcome, 'failure');
  }
  assert.equal(JSON.stringify(records).includes('synthetic RPC outage'), false);
});

void test('a probe joined by a second caller survives the abort of the caller that started it', async (t) => {
  const { local, records, released, release, pool, entries } =
    await unsentRig(t);
  const reconcile = reconciler(local.rpc, release, records);
  const starter = new AbortController();
  const joiner = new AbortController();

  const started = reconcile(pool, entries, {}, starter.signal);
  const joined = reconcile(pool, entries, {}, joiner.signal);
  starter.abort();

  assert.equal(await joined, true);
  assert.equal(await started, false);
  assert.equal(released.length, 1);
});

void test('a seller retired in this process is not probed', async (t) => {
  const { rig, local, records, released, release, pool, entries } =
    await unsentRig(t);
  const retired = new Set([rig.terms.sellerNodeId]);
  const reconcile = reconciler(local.rpc, release, records, () => retired);

  const result = await reconcile(
    pool,
    entries,
    {},
    new AbortController().signal,
  );

  assert.equal(result, false);
  assert.deepEqual(released, []);
  assert.deepEqual(records, []);
  const stored = await inspectBatchSession(channelPaths(rig));
  assert.equal(stored!.openingPending, true);
});

void test('a request still owned by this process is not probed', async (t) => {
  const { local, records, released, release, pool, entries } =
    await unsentRig(t);
  const reconcile = reconciler(local.rpc, release, records);

  const result = await reconcile(
    pool,
    entries,
    { activeRequest: () => true },
    new AbortController().signal,
  );

  assert.equal(result, false);
  assert.deepEqual(released, []);
  assert.deepEqual(records, []);
  assert.equal(entries[0]!.requestId, REQUEST_ID);
});

async function picker(t: TestContext, refuse = false) {
  const data = await unsentRig(t);
  const { rig, pool, local, records, held } = data;
  const f = await multisellerLoopback(null);
  t.after(f.close);
  let attempts = 0;
  const release: ReleaseOpening = async (...args) => {
    attempts++;
    if (refuse && attempts === 1) return false;
    const result = await manager.resolveOpening(...args);
    if (result) data.released.push(args[1]);
    return result;
  };
  const reconcile = reconciler(local.rpc, release, records);
  const entered = batchDeferred<void>();
  const resume = batchDeferred<void>();
  const manager = createBuyerSessionPool({
    ...f.options,
    pool: async () => held,
    inspect: () => held.list(),
    probeOpening: (row, signal) => reconcile(pool, [row], {}, signal),
    verify: async () => {
      entered.resolve();
      await resume.promise;
      throw new Error('stopped synthetic execution');
    },
  });
  t.after(manager.close);
  const {
    buyer: payer,
    network,
    mint,
    sellerNodeId: nodeId,
    owner,
  } = rig.terms;
  const check = () =>
    reconciledEligibility(
      { GYBLOS_HOME: rig.root },
      {
        payer,
        network,
        mint,
        nodeId,
        owner,
        activeRequest: manager.ownsRequest,
      },
      Date.now,
      async () => assert.fail('No open channel'),
      t.signal,
      manager,
      async () => false,
    );
  return {
    check,
    attempts: () => attempts,
    data,
    entered,
    resume,
    manager,
    offer: f.offers[0]!,
  };
}

for (const refuse of [false, true]) {
  void test(`a real seller check proves abandoned intent and releases it with retry=${refuse}`, async (t) => {
    const { check, attempts, data } = await picker(t, refuse);
    const sends = data.rig.vm.sends();
    const [before] = await data.held.list();
    assert.equal(before?.requestId, REQUEST_ID);
    assert.equal(before?.uncertain, true);
    if (refuse) {
      assert.equal((await check()).blocker, SESSION_CODES.STATUS_UNKNOWN);
      assert.equal(attempts(), 1);
      const [row] = await data.held.list();
      assert.equal(row?.stored?.notCreated, true);
      assert.equal(row?.requestId, REQUEST_ID);
    }
    assert.equal((await check()).blocker, null);
    assert.equal(data.released.length, 1);
    assert.equal((await data.held.budget()).committedAtomic, '0');
    assert.equal(data.rig.vm.sends(), sends);
    assert.equal((await check()).blocker, null);
    assert.equal(data.released.length, 1);
  });
}
void test('a seller check leaves abandoned intent untouched while a request owns the seller lock', async (t) => {
  const { check, attempts, data, entered, resume, manager, offer } =
    await picker(t);
  const quote = await offer.quote(1);
  assert.equal(quote.offer.nodeId, data.rig.terms.sellerNodeId);
  const active = manager.execute(quote, offer.input, t.signal);
  await entered.promise;
  try {
    assert.equal((await check()).blocker, SESSION_CODES.STATUS_UNKNOWN);
    assert.equal(attempts(), 0);
  } finally {
    resume.resolve();
    await assert.rejects(active);
  }
  assert.equal((await check()).blocker, null);
  assert.equal(attempts(), 1);
});
