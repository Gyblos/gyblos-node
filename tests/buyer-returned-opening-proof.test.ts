import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { getBase58Decoder } from '@solana/kit';

import type { ReleaseOpening } from '@gyblos/buyer/channel-observer';
import {
  batchSessionObserver,
  createBatchBuyer,
  inspectBatchPool,
  inspectBatchSession,
  proveUnsentBatchOpening,
} from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { ABSENCE_PREPARATIONS, batchAbsenceRig } from './support/batch-absence';
import { sessionNativeRpc } from './support/session-native-rpc';
import {
  heldPool,
  reconciler,
  withRpc,
  type Records,
} from './support/unsent-opening';

const NOW = 1_800_000_000_000;
const RPC_URL = 'http://127.0.0.1:9';

async function markedLandedRig(t: TestContext) {
  const rig = await batchAbsenceRig(t, ABSENCE_PREPARATIONS.LANDED);
  const vm = rig.financial.vm;
  const marked = await createBatchBuyer({
    terms: rig.financial.terms,
    paths: rig.options.paths.legacy,
    payer: vm.payer,
    now: () => NOW,
    hints: async () => ({
      blockhash: vm.hints().recentBlockhash,
      lastValidBlockHeight: vm.hints().lastValidBlockHeight,
      slot: vm.hints().recentSlot,
    }),
    openingStatus: async () => OPENING_STATUS.PRESENT,
  });
  try {
    assert.equal(await marked.openingRecovery!.claim(), true);
  } finally {
    await marked.dispose();
  }
  await rig.financial.restart();
  const journal = await inspectBatchSession(rig.options.paths.legacy);
  assert.ok(journal);
  assert.equal(journal.openingPending, true);
  return rig;
}

function probeRow(rig: Awaited<ReturnType<typeof markedLandedRig>>) {
  return {
    terms: rig.financial.terms,
    legacy: true,
    ready: true,
    requestId: null,
    uncertain: false,
    refundedAtomic: '0',
    stored: undefined,
  };
}

void test('an opening that landed and whose seller closed it with the whole deposit refunded is proven returned and released', async (t) => {
  const rig = await markedLandedRig(t);
  await rig.financial.seller().close();
  const journal = await inspectBatchSession(rig.options.paths.legacy);
  assert.ok(journal);
  const observed = await batchSessionObserver({
    terms: rig.financial.terms,
    paths: rig.options.paths.legacy,
    rpcUrl: RPC_URL,
    rpc: rig.options.rpc,
  }).settlement(journal.snapshot.channelId, new AbortController().signal);
  assert.equal(observed?.chargedAtomic, '0');
  assert.equal(observed?.refundedAtomic, rig.financial.terms.depositAtomic);
  const released: string[] = [];
  const proven = await proveUnsentBatchOpening(
    {
      pool: rig.options.paths,
      row: probeRow(rig),
      now: () => NOW,
      rpcUrl: RPC_URL,
      rpc: rig.options.rpc,
      flights: new Map(),
      release: async (channelId) => {
        released.push(channelId);
        return true;
      },
    },
    new AbortController().signal,
  );

  assert.equal(proven, true);
  assert.equal(released.length, 1);
  assert.equal(rig.signs(), 0);
  const stored = await inspectBatchSession(rig.options.paths.legacy);
  assert.equal(stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(stored?.openingReturned, true);
});

void test('an opening that landed and is still open on chain is not proven returned and keeps blocking', async (t) => {
  const rig = await markedLandedRig(t);
  const released: string[] = [];
  const proven = await proveUnsentBatchOpening(
    {
      pool: rig.options.paths,
      row: probeRow(rig),
      now: () => NOW,
      rpcUrl: RPC_URL,
      rpc: rig.options.rpc,
      flights: new Map(),
      release: async (channelId) => {
        released.push(channelId);
        return true;
      },
    },
    new AbortController().signal,
  );

  assert.equal(proven, false);
  assert.equal(released.length, 0);
  const stored = await inspectBatchSession(rig.options.paths.legacy);
  assert.equal(stored?.snapshot.state, SESSION_STATES.OPEN);
  assert.notEqual(stored?.openingReturned, true);
});

void test('reconcile releases a marked opening that the seller closed with the whole deposit refunded', async (t) => {
  const rig = await markedLandedRig(t);
  await rig.financial.seller().close();
  const pool = rig.options.paths;
  const held = await heldPool(rig.financial, NOW);
  t.after(() => held.dispose());
  const entries = await inspectBatchPool(pool, { includeLegacy: true });
  const records: Records = [];
  const released: string[] = [];
  const release: ReleaseOpening = async (
    sellerNodeId,
    channelId,
    requestId,
  ) => {
    released.push(channelId);
    return held.resolve(sellerNodeId, undefined, channelId, requestId);
  };
  const local = sessionNativeRpc(rig.financial.vm);
  const reconcile = reconciler(local.rpc, release, records);

  assert.equal(
    await reconcile(pool, entries, {}, new AbortController().signal),
    true,
  );
  assert.equal(released.length, 1);
  assert.equal((await held.budget()).committedAtomic, '0');
});

function failingRead(method: string) {
  return {
    [method]: () => ({
      send: async () => assert.fail(`synthetic ${method} failure`),
    }),
  };
}

function forbiddenChainReads<T extends object>(rpc: T): T {
  return new Proxy(rpc, {
    get: (target, name) =>
      typeof name === 'string' && /^(get|is|simulate)[A-Z]/.test(name)
        ? () => ({ send: async () => assert.fail('chain read forbidden') })
        : Reflect.get(target, name),
  });
}

void test('a settlement read that fails leaves a marked opening unproven and unreleased', async (t) => {
  const rig = await markedLandedRig(t);
  await rig.financial.seller().close();
  const released: string[] = [];
  const proven = await proveUnsentBatchOpening(
    {
      pool: rig.options.paths,
      row: probeRow(rig),
      now: () => NOW,
      rpcUrl: RPC_URL,
      rpc: withRpc(rig.options.rpc, failingRead('getTransaction')),
      flights: new Map(),
      release: async (channelId) => {
        released.push(channelId);
        return true;
      },
    },
    new AbortController().signal,
  );

  assert.equal(proven, false);
  assert.equal(released.length, 0);
  const stored = await inspectBatchSession(rig.options.paths.legacy);
  assert.equal(stored?.snapshot.state, SESSION_STATES.OPEN);
});

void test('a proven return whose release failed is released again from its stored settlement without a chain read', async (t) => {
  const rig = await markedLandedRig(t);
  await rig.financial.seller().close();
  const released: string[] = [];
  const first = await proveUnsentBatchOpening(
    {
      pool: rig.options.paths,
      row: probeRow(rig),
      now: () => NOW,
      rpcUrl: RPC_URL,
      rpc: rig.options.rpc,
      flights: new Map(),
      release: async (channelId) => {
        released.push(channelId);
        return false;
      },
    },
    new AbortController().signal,
  );
  assert.equal(first, false);

  const second = await proveUnsentBatchOpening(
    {
      pool: rig.options.paths,
      row: probeRow(rig),
      now: () => NOW,
      rpcUrl: RPC_URL,
      rpc: forbiddenChainReads(rig.options.rpc),
      flights: new Map(),
      release: async (channelId) => {
        released.push(channelId);
        return true;
      },
    },
    new AbortController().signal,
  );

  assert.equal(second, true);
  assert.equal(released.length, 2);
  const stored = await inspectBatchSession(rig.options.paths.legacy);
  assert.equal(stored?.openingReturned, true);
});

const LATER_TOP_UP = getBase58Decoder().decode(new Uint8Array(64).fill(9));

type Rpc = NonNullable<Parameters<typeof proveUnsentBatchOpening>[0]['rpc']>;

function withLaterTopUp(
  rpc: Rpc,
  channelId: string,
  mint: string,
  failing = false,
): Rpc {
  const topUp = {
    meta: {
      err: null,
      preTokenBalances: [
        {
          accountIndex: 1,
          mint,
          owner: channelId,
          uiTokenAmount: { amount: '0' },
        },
      ],
      postTokenBalances: [
        {
          accountIndex: 1,
          mint,
          owner: channelId,
          uiTokenAmount: { amount: '500000' },
        },
      ],
    },
    transaction: { message: { accountKeys: [channelId] } },
  };
  return new Proxy(rpc, {
    get: (target, name) => {
      if (name === 'getSignaturesForAddress')
        return (...args: Parameters<Rpc['getSignaturesForAddress']>) => ({
          send: async () => {
            const rows = await target.getSignaturesForAddress(...args).send();
            const [newest] = rows;
            return newest
              ? [{ ...newest, signature: LATER_TOP_UP }, ...rows]
              : rows;
          },
        });
      if (name === 'getTransaction')
        return (...args: Parameters<Rpc['getTransaction']>) => ({
          send: async () => {
            if (args[0] !== LATER_TOP_UP)
              return target.getTransaction(...args).send();
            if (failing) assert.fail('synthetic later read failure');
            return topUp;
          },
        });
      return Reflect.get(target, name);
    },
  });
}

void test('the shared settlement reading is unchanged: it still reports a close that a later top-up followed', async (t) => {
  const rig = await markedLandedRig(t);
  await rig.financial.seller().close();
  const journal = await inspectBatchSession(rig.options.paths.legacy);
  assert.ok(journal);
  const observed = await batchSessionObserver({
    terms: rig.financial.terms,
    paths: rig.options.paths.legacy,
    rpcUrl: RPC_URL,
    rpc: withLaterTopUp(
      rig.options.rpc,
      journal.snapshot.channelId,
      rig.financial.terms.mint,
    ),
  }).settlement(journal.snapshot.channelId, new AbortController().signal);
  assert.equal(observed?.chargedAtomic, '0');
  assert.equal(observed?.refundedAtomic, rig.financial.terms.depositAtomic);
});

void test('a read that fails on a later transaction keeps the close unproven', async (t) => {
  const rig = await markedLandedRig(t);
  await rig.financial.seller().close();
  const journal = await inspectBatchSession(rig.options.paths.legacy);
  assert.ok(journal);
  const released: string[] = [];
  const proven = await proveUnsentBatchOpening(
    {
      pool: rig.options.paths,
      row: probeRow(rig),
      now: () => NOW,
      rpcUrl: RPC_URL,
      rpc: withLaterTopUp(
        rig.options.rpc,
        journal.snapshot.channelId,
        rig.financial.terms.mint,
        true,
      ),
      flights: new Map(),
      release: async (channelId) => {
        released.push(channelId);
        return true;
      },
    },
    new AbortController().signal,
  );

  assert.equal(proven, false);
  assert.equal(released.length, 0);
  const stored = await inspectBatchSession(rig.options.paths.legacy);
  assert.equal(stored?.snapshot.state, SESSION_STATES.OPEN);
});

void test('an escrow top-up after the refund close keeps the close unproven', async (t) => {
  const rig = await markedLandedRig(t);
  await rig.financial.seller().close();
  const journal = await inspectBatchSession(rig.options.paths.legacy);
  assert.ok(journal);
  const released: string[] = [];
  const proven = await proveUnsentBatchOpening(
    {
      pool: rig.options.paths,
      row: probeRow(rig),
      now: () => NOW,
      rpcUrl: RPC_URL,
      rpc: withLaterTopUp(
        rig.options.rpc,
        journal.snapshot.channelId,
        rig.financial.terms.mint,
      ),
      flights: new Map(),
      release: async (channelId) => {
        released.push(channelId);
        return true;
      },
    },
    new AbortController().signal,
  );

  assert.equal(proven, false);
  assert.equal(released.length, 0);
  const stored = await inspectBatchSession(rig.options.paths.legacy);
  assert.equal(stored?.snapshot.state, SESSION_STATES.OPEN);
});

for (const writer of ['seller', 'buyer', 'recovery'] as const) {
  void test(`a later escrow increase blocks the ${writer} settlement write`, async (t) => {
    const rig = await markedLandedRig(t);
    const { financial, options } = rig;
    t.after(() => financial.dispose());
    const journal = await inspectBatchSession(options.paths.legacy);
    assert.ok(journal);
    const channelId = journal.snapshot.channelId;
    const rpc = withLaterTopUp(options.rpc, channelId, financial.terms.mint);
    const paths =
      writer === 'seller'
        ? financial.sellerOptions.paths
        : options.paths.legacy;
    const observer = batchSessionObserver({
      paths,
      terms: financial.terms,
      rpcUrl: RPC_URL,
      rpc,
    });
    if (writer === 'seller') {
      financial.sellerOptions.observe = async (id) =>
        (await financial.observe(id)) ? observer.settlement(id) : undefined;
      await financial.restart();
      await assert.rejects(financial.seller().close(), {
        code: SESSION_CODES.UNVERIFIED,
      });
    } else {
      await financial.seller().close();
      if (writer === 'buyer') {
        const buyer = await createBatchBuyer(financial.buyerOptions);
        t.after(() => buyer.dispose());
        await assert.rejects(buyer.reconcile(observer.settlement), {
          code: SESSION_CODES.UNVERIFIED,
        });
      } else {
        options.rpc = rpc;
        const [result] = await rig.recover();
        assert.equal(result?.failure, SESSION_CODES.UNVERIFIED);
      }
    }
    const after = await inspectBatchSession(paths);
    assert.ok(after);
    assert.notEqual(after.snapshot.state, SESSION_STATES.CLOSED);
    assert.equal(after.settled, undefined);
  });
}

void test('a later receipt failure leaves one content-free diagnostic and no refund credit', async (t) => {
  const rig = await markedLandedRig(t);
  await rig.financial.seller().close();
  const pool = rig.options.paths;
  const entries = await inspectBatchPool(pool, { includeLegacy: true });
  const id = entries[0]?.stored?.snapshot.channelId;
  assert.ok(id);
  const records: Records = [];
  const reconcile = reconciler(
    withLaterTopUp(rig.options.rpc, id, rig.financial.terms.mint, true),
    async () => assert.fail('no credit'),
    records,
  );
  assert.equal(
    await reconcile(pool, entries, {}, new AbortController().signal),
    false,
  );
  assert.equal(records.length, 1);
  assert.equal(records[0]?.phase, 'reconcile');
  assert.equal(records[0]?.outcome, 'failure');
  assert.ok(!JSON.stringify(records).includes(id));
  assert.ok(!JSON.stringify(records).includes('synthetic later read failure'));
});
