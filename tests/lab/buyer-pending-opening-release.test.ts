import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  reconciledEligibility,
  reconcileOpeningAt,
  type ReleaseOpening,
} from '@gyblos/buyer/channel-observer';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import {
  createBatchBuyer,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import {
  OPENING_STATUS,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';

import { batchNativeFinancial } from '../support/batch-native';
import { sessionNativeRpc } from '../support/session-native-rpc';
import {
  channelPaths,
  eligibility,
  heldPool,
  neverLandedOpening,
  OFFLINE_RPC_URL,
  reconciler,
  unsentRig,
  type Records,
} from '../support/unsent-opening';

function stalledRpc<T extends object>(rpc: T): T {
  return new Proxy(rpc, {
    get: (target, name) =>
      typeof name === 'string' && /^(get|is)[A-Z]/.test(name)
        ? () => ({ send: () => new Promise(() => undefined) })
        : Reflect.get(target, name),
  });
}

void test('two live callers of one pending row release it once', async (t) => {
  const { local, records, released, release, pool, entries } =
    await unsentRig(t);
  const reconcile = reconciler(local.rpc, release, records);

  const first = reconcile(pool, entries, {}, new AbortController().signal);
  const second = reconcile(pool, entries, {}, new AbortController().signal);

  assert.equal(await first, true);
  assert.equal(await second, true);
  assert.equal(released.length, 1);
  assert.equal(
    records.filter((record) => record.outcome === 'success').length,
    1,
  );
});

void test('an opening whose child journal this process still holds is released after its owner proves it absent', async (t) => {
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
  const owner = await createBatchBuyer({
    terms: rig.terms,
    paths: batchPoolChannelPaths(
      batchPoolPathsIn({ GYBLOS_HOME: rig.root }),
      rig.terms.sellerNodeId,
    ),
    payer: rig.vm.payer,
    now: () => now,
    hints: async () => ({
      blockhash: rig.vm.hints().recentBlockhash,
      lastValidBlockHeight: rig.vm.hints().lastValidBlockHeight,
      slot: rig.vm.hints().recentSlot,
    }),
    openingStatus: async () => OPENING_STATUS.ABSENT,
  });
  t.after(() => owner.dispose().catch(() => undefined));
  const records: Records = [];
  const released: string[] = [];
  const release: ReleaseOpening = async (sellerNodeId, channelId) => {
    released.push(channelId);
    return held.resolve(sellerNodeId, undefined, channelId);
  };
  const releaseHeld = async () => {
    const status = await owner.openingRecovery!.status(
      new AbortController().signal,
    );
    if (status !== OPENING_STATUS.ABSENT) return false;
    await owner.dispose();
    return true;
  };

  const result = await eligibility(
    rig,
    now,
    local.rpc,
    records,
    release,
    releaseHeld,
  );

  assert.equal(result.blocker, null);
  assert.equal(released.length, 1);
  const stored = await inspectBatchSession(channelPaths(rig));
  assert.equal(Reflect.get(stored!, 'notCreated'), true);
  assert.equal(records.length, 1);
  assert.equal(records[0]!.code, SESSION_CODES.OPENING_ABSENT);
  assert.equal(records[0]!.outcome, 'success');
});

void test('a pending replacement opening of a seller whose earlier channel was retired on disk is probed', async (t) => {
  const { rig, local, records, released, release, pool, entries } =
    await unsentRig(t);
  const replacement = entries.map((row) => ({
    ...row,
    stored: { ...row.stored!, retiredSellerNodeIds: [rig.terms.sellerNodeId] },
  }));
  const reconcile = reconciler(local.rpc, release, records);

  const result = await reconcile(
    pool,
    replacement,
    {},
    new AbortController().signal,
  );

  assert.equal(result, true);
  assert.equal(released.length, 1);
});

void test('a stalled probe cannot hold the spend decision past its budget', async (t) => {
  const { rig, local, records, released, release, pool, entries } =
    await unsentRig(t);
  const reconcile = reconcileOpeningAt({
    rpcUrl: OFFLINE_RPC_URL,
    rpc: stalledRpc(local.rpc),
    diagnostics: (record) => records.push(record),
    release,
    flights: new Map(),
    budgetMs: 200,
  });

  const started = performance.now();
  const result = await reconcile(pool, entries, {}, AbortSignal.timeout(5_000));

  assert.equal(result, false);
  assert.ok(performance.now() - started < 2_000);
  assert.deepEqual(released, []);
  const stored = await inspectBatchSession(channelPaths(rig));
  assert.equal(stored!.openingPending, true);
});

void test('a pending opening is not probed for a selection pinned to another seller', async (t) => {
  const { rig } = await unsentRig(t);
  let probes = 0;
  const result = await reconciledEligibility(
    { GYBLOS_HOME: rig.root },
    {
      payer: rig.terms.buyer,
      network: rig.terms.network,
      mint: rig.terms.mint,
      nodeId: rig.terms.sellerNodeId,
      owner: rig.terms.owner,
      pinnedNodeId: '99'.repeat(32),
    },
    () => Date.now(),
    async () => assert.fail('no channel status is expected for another seller'),
    new AbortController().signal,
    async () => {
      probes += 1;
      return false;
    },
    async () => false,
  );
  assert.equal(probes, 0);
  assert.equal(result.blocker, SESSION_CODES.BINDING);
});

void test('a release for a channel other than the proven one is refused', async (t) => {
  const { rig, held } = await unsentRig(t);
  const stored = await inspectBatchSession(channelPaths(rig));
  assert.equal(
    await held.resolve(rig.terms.sellerNodeId, undefined, '00'.repeat(32)),
    false,
  );
  assert.equal(
    (await inspectBatchSession(channelPaths(rig)))!.openingPending,
    true,
  );
  assert.equal(
    await held.resolve(
      rig.terms.sellerNodeId,
      undefined,
      stored!.snapshot.channelId,
    ),
    true,
  );
});

void test('a credential-blocked selection is not probed through the eligibility wrapper', async (t) => {
  const { rig } = await unsentRig(t);
  let probes = 0;
  const result = await reconciledEligibility(
    { GYBLOS_HOME: rig.root },
    {
      payer: rig.terms.buyer,
      network: rig.terms.network,
      mint: rig.terms.mint,
      nodeId: rig.terms.sellerNodeId,
      owner: rig.terms.owner,
    },
    () => Date.now(),
    async () => assert.fail('no channel status is expected for a blocked key'),
    new AbortController().signal,
    async () => {
      probes += 1;
      return false;
    },
    async () => true,
  );
  assert.equal(probes, 0);
  assert.equal(result.blocker, BUYER_KEY_CODES.REVIEW);
});

class CountingFlights extends Map<
  string,
  { proof: Promise<boolean>; owner: AbortSignal }
> {
  starts = 0;
  override set(
    key: string,
    value: { proof: Promise<boolean>; owner: AbortSignal },
  ): this {
    this.starts += 1;
    return super.set(key, value);
  }
}

void test('an aborted pass starts no second probe after a held journal is released', async (t) => {
  const now = 1_800_000_000_000;
  const { rig, local, records, released, release, pool, entries } =
    await unsentRig(t);
  const owner = await createBatchBuyer({
    terms: rig.terms,
    paths: batchPoolChannelPaths(
      batchPoolPathsIn({ GYBLOS_HOME: rig.root }),
      rig.terms.sellerNodeId,
    ),
    payer: rig.vm.payer,
    now: () => now,
    hints: async () => ({
      blockhash: rig.vm.hints().recentBlockhash,
      lastValidBlockHeight: rig.vm.hints().lastValidBlockHeight,
      slot: rig.vm.hints().recentSlot,
    }),
    openingStatus: async () => OPENING_STATUS.ABSENT,
  });
  t.after(() => owner.dispose().catch(() => undefined));
  const controller = new AbortController();
  const flights = new CountingFlights();
  const reconcile = reconcileOpeningAt({
    rpcUrl: OFFLINE_RPC_URL,
    rpc: local.rpc,
    diagnostics: (record) => records.push(record),
    release,
    releaseHeld: async () => {
      controller.abort();
      return true;
    },
    flights,
  });

  const result = await reconcile(pool, entries, {}, controller.signal);

  assert.equal(result, false);
  assert.deepEqual(released, []);
  assert.equal(flights.starts, 1);
});

function flippingRpc<T extends object>(rpc: T, flip: () => void): T {
  return new Proxy(rpc, {
    get: (target, name) => {
      const value: unknown = Reflect.get(target, name);
      if (
        typeof name !== 'string' ||
        !/^(get|is)[A-Z]/.test(name) ||
        typeof value !== 'function'
      )
        return value;
      return (...args: unknown[]) => {
        flip();
        return (value as (...values: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

void test('a key that turns blocked during a probe refuses the eligibility that probed it', async (t) => {
  const now = 1_800_000_000_000;
  const { rig, local, records, release } = await unsentRig(t);
  let blocked = false;
  const result = await eligibility(
    rig,
    now,
    flippingRpc(local.rpc, () => {
      blocked = true;
    }),
    records,
    release,
    undefined,
    async () => blocked,
  );
  assert.equal(result.blocker, BUYER_KEY_CODES.REVIEW);
});

void test('a key that turns blocked between two probes of one pass starts no second probe', async (t) => {
  const { local, records, released, release, pool, entries } =
    await unsentRig(t);
  const [row] = entries;
  const other = {
    ...row!,
    terms: { ...row!.terms, sellerNodeId: '56'.repeat(32) },
  };
  let checks = 0;
  const reconcile = reconciler(local.rpc, release, records);

  await reconcile(
    pool,
    [row!, other],
    {
      keysBlocked: async () => {
        checks += 1;
        return checks > 1;
      },
    },
    new AbortController().signal,
  );

  assert.equal(released.length, 1);
  assert.equal(
    records.filter((record) => record.outcome === 'failure').length,
    0,
  );
});

void test('a proven absence records its success at debug level', async (t) => {
  const { local, records, release, pool, entries } = await unsentRig(t);
  const reconcile = reconciler(local.rpc, release, records);

  assert.equal(
    await reconcile(pool, entries, {}, new AbortController().signal),
    true,
  );
  const success = records.find((record) => record.outcome === 'success');
  assert.equal(success?.level, DIAGNOSTIC_LEVELS.DEBUG);
});
