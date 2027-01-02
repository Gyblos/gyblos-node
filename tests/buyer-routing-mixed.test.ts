import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import {
  BuyerRoutingError,
  parseBuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import {
  BUYER_BUSY_POLICIES,
  BUYER_ROUTING_CODES,
} from '@gyblos/core/constants';
import {
  createBuyerRouter,
  UnsentSellerBusyError,
  type BuyerRoutePorts,
  type BuyerRouteSelection,
} from '@gyblos/node/buyer-routing';
import { MODEL_IDS } from '@gyblos/protocol/constants';

import { batchDeferred } from './support/batch-deferred';
import { multisellerSession } from './support/multiseller-session';

type Policy = (typeof BUYER_BUSY_POLICIES)[keyof typeof BUYER_BUSY_POLICIES];

async function mixed(
  t: TestContext,
  onBusy: Policy,
  queueWaitMs = 5000,
  { pinned = true, allowHigherPriceFallback = false } = {},
) {
  const source = await multisellerSession();
  t.after(source.close);
  const seller = source.offers[0]!;
  const paid = await seller.quote(1, { blockWindow: 4 });
  const other = await seller.quote(4, { blockWindow: 4 });
  const { nodeId, prices, model, selection } = paid.offer;
  const freeId = MODEL_IDS.QWEN3_1_7B;
  assert.notEqual(selection.modelId, freeId);
  const secondModel = {
    selection: { ...selection, modelId: freeId },
    model: { ...model, name: freeId },
  };
  const repriced = await seller.quote(5, secondModel);
  const free = await Promise.all(
    [2, 3].map((n) =>
      seller.quote(n, {
        maxAtomic: '0',
        prices: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
        ...secondModel,
      }),
    ),
  );
  let shared = false;
  const noCandidates = new Error('no alternative');
  const router = createBuyerRouter({
    now: source.a.now,
    policy: parseBuyerRoutingPolicy({
      onBusy,
      queueWaitMs,
      allowHigherPriceFallback,
    }),
    ...(pinned && { pinnedNodeId: nodeId }),
    priceCeilings: prices,
    sharing: (id) => id === nodeId && shared,
    windowSize: () => (shared ? 4 : 1),
    unresolved: async () => false,
    noCandidates: (error) => error === noCandidates,
    reference: async () => prices,
  });
  const ready = batchDeferred<void>();
  const dispatch = batchDeferred<void>();
  const dispatched = batchDeferred<void>();
  const searched = batchDeferred<void>();
  const release = batchDeferred<void>();
  const results: string[] = [];
  const signal = AbortSignal.timeout(8000);
  const ports: BuyerRoutePorts<string> = {
    select: async () => ({ nodeId, quote: paid }),
    paid: async (_winner, _, sending) => {
      ready.resolve();
      await dispatch.promise;
      shared = true;
      sending?.();
      dispatched.resolve();
      await release.promise;
      return 'paid';
    },
    free: async () => assert.fail('wrong route'),
  };
  const first = router.execute(ports, signal);
  t.after(async () => {
    dispatch.resolve();
    release.resolve();
    await Promise.allSettled([first]);
    await router.close();
  });
  await ready.promise;
  let selected = 0;
  let paidAttempts = 0;
  let alternatives = 0;
  const policies: BuyerRouteSelection[] = [];
  const askFree = ({
    stop = signal,
    changed = false,
    remote = false,
    raised = false,
  } = {}) =>
    router.execute(
      {
        select: async (excluded, _, policy) => {
          if (excluded.has(nodeId)) {
            alternatives++;
            searched.resolve();
            throw noCandidates;
          }
          policies.push(policy);
          const quote =
            selected++ === 0 ? free[0] : changed ? repriced : free[1];
          assert.ok(quote);
          return {
            nodeId,
            quote,
            ...(raised &&
              quote === repriced && { raisedFrom: free[0]!.offer.prices }),
          };
        },
        paid: async () => {
          paidAttempts++;
          return 'repriced';
        },
        free: async (winner, _, sending) => {
          if (remote && selected === 1)
            throw new UnsentSellerBusyError(nodeId, true);
          sending?.();
          results.push(winner.quote.offer.requestId);
          return 'free';
        },
      },
      stop,
    );
  const another = () =>
    router.execute(
      {
        ...ports,
        select: async () => ({ nodeId, quote: other }),
        paid: async (_winner, _, sending) => {
          sending?.();
          return 'other';
        },
      },
      signal,
    );
  return {
    router,
    first,
    askFree,
    results,
    dispatch,
    dispatched: dispatched.promise,
    searched: searched.promise,
    release,
    another,
    selected: () => selected,
    paidAttempts: () => paidAttempts,
    alternatives: () => alternatives,
    policies,
    fresh: free[1]!.offer.requestId,
  };
}

async function deferred(
  t: TestContext,
  changed: boolean,
  allowHigherPriceFallback = false,
) {
  const f = await mixed(t, BUYER_BUSY_POLICIES.REROUTE, 5000, {
    pinned: false,
    allowHigherPriceFallback,
  });
  f.dispatch.resolve();
  await f.dispatched;
  const pending = Promise.allSettled([f.askFree({ changed })]);
  await f.searched;
  assert.equal(f.selected(), 1);
  assert.equal(f.alternatives(), 1);
  f.release.resolve();
  assert.equal((await f.first).result, 'paid');
  const [result] = await pending;
  assert.equal(f.selected(), 2);
  return { f, result };
}

void test('C02 unpinned rerouting keeps a free quote at zero after exhausting alternatives', async (t) => {
  const { f, result } = await deferred(t, true);
  assert.equal(f.paidAttempts(), 0);
  assert.equal(result.status, 'rejected');
  assert.ok(result.reason instanceof BuyerRoutingError);
  assert.equal(result.reason.code, BUYER_ROUTING_CODES.BUSY);
  assert.equal(f.policies[1]?.priceCeilings.inputAtomicPerMtok, '0');
  assert.equal(f.policies[1]?.maximumCeilings?.outputAtomicPerMtok, '0');
  assert.equal(f.router.activeRequests(), 0);
});

void test('C02 unpinned rerouting can still accept a fresh free quote', async (t) => {
  const { f, result } = await deferred(t, false);
  assert.equal(f.paidAttempts(), 0);
  assert.equal(result.status, 'fulfilled');
  assert.equal(result.value.result, 'free');
  assert.deepEqual(f.results, [f.fresh]);
});

void test('C02 a buyer may explicitly allow a higher price within configured limits', async (t) => {
  const { f, result } = await deferred(t, true, true);
  assert.equal(f.paidAttempts(), 1);
  assert.equal(result.status, 'fulfilled');
  assert.equal(result.value.result, 'repriced');
});

for (const raised of [false, true]) {
  void test(
    'C02 unsent remote busy keeps a free retry at zero with raised ceiling ' +
      raised,
    async (t) => {
      const f = await mixed(t, BUYER_BUSY_POLICIES.REROUTE);
      f.dispatch.resolve();
      f.release.resolve();
      await f.first;
      const [result] = await Promise.allSettled([
        f.askFree({ changed: true, remote: true, raised }),
      ]);
      assert.equal(f.paidAttempts(), 0);
      assert.equal(f.selected(), 2);
      assert.equal(result.status, 'rejected');
      assert.ok(result.reason instanceof BuyerRoutingError);
      assert.equal(result.reason.code, BUYER_ROUTING_CODES.BUSY);
      assert.equal(f.router.activeRequests(), 0);
    },
  );
}

for (const onBusy of [BUYER_BUSY_POLICIES.WAIT, BUYER_BUSY_POLICIES.REROUTE]) {
  void test(
    'C02 a free waiter cannot be upgraded to a paid model on requote under ' +
      onBusy,
    async (t) => {
      const f = await mixed(t, onBusy);
      const pending = assert.rejects(f.askFree({ changed: true }), {
        code: BUYER_ROUTING_CODES.BUSY,
      });
      await setImmediate();
      f.dispatch.resolve();
      await setImmediate();
      f.release.resolve();
      await f.first;
      await pending;
      assert.equal(f.selected(), 2);
      assert.equal(f.paidAttempts(), 0);
      assert.deepEqual(f.results, []);
    },
  );
  void test(
    'C02 cancelling an exclusive free turn preserves the active paid seller under ' +
      onBusy,
    async (t) => {
      const f = await mixed(t, onBusy);
      const controller = new AbortController();
      const stopped = assert.rejects(f.askFree({ stop: controller.signal }), {
        name: 'AbortError',
      });
      await setImmediate();
      f.dispatch.resolve();
      await setImmediate();
      assert.equal(f.selected(), 1);
      controller.abort();
      await stopped;
      assert.equal(f.router.activeRequests(), 1);
      assert.equal((await f.another()).result, 'other');
      f.release.resolve();
      assert.equal((await f.first).result, 'paid');
      assert.equal(f.selected(), 1);
      assert.deepEqual(f.results, []);
      assert.equal(f.router.activeRequests(), 0);
    },
  );
  void test(
    'C02 a free model keeps its turn behind a shared paid opening under ' +
      onBusy,
    async (t) => {
      const f = await mixed(t, onBusy);
      const pending = f.askFree();
      const outcome = Promise.allSettled([pending]);
      await setImmediate();
      assert.equal(f.selected(), 0);
      f.dispatch.resolve();
      await setImmediate();
      assert.equal(f.selected(), 1);
      assert.equal((await f.another()).result, 'other');
      await setImmediate();
      const beforeRelease = f.selected();
      assert.deepEqual([...f.results], []);
      f.release.resolve();
      assert.equal((await f.first).result, 'paid');
      await outcome;
      assert.equal((await pending).result, 'free');
      assert.equal(beforeRelease, 1);
      assert.equal(f.selected(), 2);
      assert.deepEqual(f.results, [f.fresh]);
      assert.equal(f.router.activeRequests(), 0);
    },
  );
}

void test('C02 exclusive free work keeps the original WAIT deadline after paid dispatch', async (t) => {
  const f = await mixed(t, BUYER_BUSY_POLICIES.WAIT, 100);
  const result = assert.rejects(f.askFree(), {
    code: BUYER_ROUTING_CODES.QUEUE_TIMEOUT,
  });
  await setImmediate();
  f.dispatch.resolve();
  await result;
  assert.equal(f.selected(), 1);
  assert.deepEqual(f.results, []);
  assert.equal((await f.another()).result, 'other');
  f.release.resolve();
  await f.first;
  assert.equal(f.router.activeRequests(), 0);
});
