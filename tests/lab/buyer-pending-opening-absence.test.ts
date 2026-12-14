import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { getBase58Decoder } from '@solana/kit';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import {
  reconcileOpeningAt,
  type ReleaseOpening,
} from '@gyblos/buyer/channel-observer';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import {
  batchSessionObserver,
  createBatchBuyer,
  inspectBatchPool,
  inspectBatchSession,
  openBatchBuyerPool,
  type BatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { batchNativeFinancial } from '../support/batch-native';
import { sessionNativeRpc } from '../support/session-native-rpc';

type Rig = Awaited<ReturnType<typeof batchNativeFinancial>>;
type Rpc = Parameters<typeof batchSessionObserver>[0]['rpc'];
type Records = Parameters<DiagnosticSink>[0][];

const SYNTHETIC_SIGNATURE = getBase58Decoder().decode(
  new Uint8Array(64).fill(7),
);
const OFFLINE_RPC_URL = 'http://127.0.0.1:9';

function channelPaths(rig: Rig) {
  return batchPoolChannelPaths(
    batchPoolPathsIn({ GYBLOS_HOME: rig.root }),
    rig.terms.sellerNodeId,
  );
}

const REQUEST_ID = '11'.repeat(16);

async function neverLandedOpening(rig: Rig, now: number, held: BatchBuyerPool) {
  const env = { GYBLOS_HOME: rig.root };
  const terms = rig.terms;
  await rig.buyer.dispose();
  await held.allocate(terms);
  await held.begin(terms.sellerNodeId, REQUEST_ID);
  const vm = rig.vm;
  const buyer = await createBatchBuyer({
    terms,
    paths: batchPoolChannelPaths(batchPoolPathsIn(env), terms.sellerNodeId),
    payer: vm.payer,
    now: () => now,
    hints: async () => ({
      blockhash: vm.hints().recentBlockhash,
      lastValidBlockHeight: vm.hints().lastValidBlockHeight,
      slot: vm.hints().recentSlot,
    }),
    openingStatus: async () => OPENING_STATUS.UNKNOWN,
  });
  try {
    await buyer.open();
    assert.equal(await buyer.openingRecovery!.claim(), true);
  } finally {
    await buyer.dispose();
  }
  rig.vm.expire();
}

function withRpc(rpc: object, methods: Record<string, unknown>) {
  return new Proxy(rpc, {
    get: (target, name) =>
      typeof name === 'string' && Object.hasOwn(methods, name)
        ? methods[name]
        : Reflect.get(target, name),
  });
}

function eligibility(
  rig: Rig,
  now: number,
  rpc: Rpc,
  records: Records,
  release: ReleaseOpening,
) {
  return paidChannelEligibility(
    { GYBLOS_HOME: rig.root },
    {
      payer: rig.terms.buyer,
      network: rig.terms.network,
      mint: rig.terms.mint,
      nodeId: rig.terms.sellerNodeId,
      owner: rig.terms.owner,
    },
    () => now,
    (paths, terms, channelId, signal) =>
      batchSessionObserver({
        paths,
        terms,
        rpc,
        rpcUrl: OFFLINE_RPC_URL,
      }).status(channelId, signal),
    new AbortController().signal,
    reconcileOpeningAt({
      rpcUrl: OFFLINE_RPC_URL,
      rpc,
      diagnostics: (record) => records.push(record),
      release,
      flights: new Map(),
    }),
  );
}

async function heldPool(rig: Rig, now: number) {
  return openBatchBuyerPool({
    paths: batchPoolPathsIn({ GYBLOS_HOME: rig.root }),
    totalDepositAtomic: '1000',
    now: () => now,
    backend: async () => assert.fail('No replacement backend'),
  });
}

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
  assert.equal(records.length, 2);
  for (const record of records) {
    assert.equal(record.phase, 'reconcile');
    assert.equal(record.outcome, 'failure');
  }
  assert.equal(JSON.stringify(records).includes('synthetic RPC outage'), false);
});

function reconciler(
  rpc: Rpc,
  release: ReleaseOpening,
  records: Records,
  retired?: () => ReadonlySet<string>,
) {
  return reconcileOpeningAt({
    rpcUrl: OFFLINE_RPC_URL,
    rpc,
    diagnostics: (record) => records.push(record),
    release,
    flights: new Map(),
    retired,
  });
}

async function unsentRig(t: TestContext) {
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
  const records: Records = [];
  const released: string[] = [];
  const release: ReleaseOpening = async (sellerNodeId, channelId) => {
    released.push(channelId);
    return held.resolve(sellerNodeId, undefined, channelId);
  };
  const pool = batchPoolPathsIn({ GYBLOS_HOME: rig.root });
  return {
    rig,
    local: sessionNativeRpc(rig.vm),
    records,
    released,
    release,
    pool,
    entries: await inspectBatchPool(pool, { includeLegacy: true }),
  };
}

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
