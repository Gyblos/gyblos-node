import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import {
  createBuyerRouter,
  UnsentSellerBusyError,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';

import { batchDeferred } from './support/batch-deferred';
import { multisellerSession } from './support/multiseller-session';

class NoSeller extends Error {}
const SELECT_MS = 10;

async function sellers(t: TestContext, count: 1 | 2) {
  const source = await multisellerSession();
  const quotes = await Promise.all(
    source.offers.slice(0, count).map((offer, index) => offer.quote(index + 1)),
  );
  const router = createBuyerRouter({
    now: source.a.now,
    policy: parseBuyerRoutingPolicy(undefined),
    priceCeilings: {
      inputAtomicPerMtok: '9000000',
      outputAtomicPerMtok: '9000000',
    },
    unresolved: () => delay(SELECT_MS, false),
    reference: async () => quotes[0]!.offer.prices,
    noCandidates: (error) => error instanceof NoSeller,
  });
  t.after(async () => {
    await router.close();
    await source.close();
  });
  const order: string[] = [];
  const ports = (
    name: string,
    answer: (nodeId: string) => Promise<unknown> = () => delay(SELECT_MS),
  ) =>
    ({
      select: async (excluded, signal, { pinnedNodeId }) => {
        await delay(SELECT_MS, undefined, { signal });
        const quote = quotes.find(
          ({ offer }) =>
            !excluded.has(offer.nodeId) &&
            (!pinnedNodeId || pinnedNodeId === offer.nodeId),
        );
        if (!quote) throw new NoSeller();
        return { nodeId: quote.offer.nodeId, quote };
      },
      free: async () => assert.fail('priced quotes only'),
      paid: async (winner, _signal, sending) => {
        sending?.();
        order.push(name);
        await answer(winner.nodeId);
        return name;
      },
    }) satisfies BuyerRoutePorts<string>;
  const ask = (
    route: BuyerRoutePorts<string>,
    signal = AbortSignal.timeout(5000),
  ) => router.execute(route, signal);
  return {
    ask,
    order,
    ports,
    nodeIds: quotes.map(({ offer }) => offer.nodeId),
  };
}

void test('a question that waits for its seller goes before the ones that arrive later', async (t) => {
  const { ask, order, ports } = await sellers(t, 1);
  const started = batchDeferred<void>();
  const finish = batchDeferred<void>();
  const first = ask(
    ports('first', async () => {
      started.resolve();
      await finish.promise;
    }),
  );
  await started.promise;
  const waiting = ask(ports('waiting'));
  await delay(SELECT_MS * 5);
  finish.resolve();
  await first;
  for (const name of ['later 1', 'later 2', 'later 3']) await ask(ports(name));
  assert.equal((await waiting).result, 'waiting');
  assert.deepEqual(order, [
    'first',
    'waiting',
    'later 1',
    'later 2',
    'later 3',
  ]);
});

void test('a question cancelled just after its turn arrives hands the seller to the next one', async (t) => {
  const { ask, order, ports } = await sellers(t, 1);
  const started = batchDeferred<void>();
  const finish = batchDeferred<void>();
  const first = ask(
    ports('first', async () => {
      started.resolve();
      await finish.promise;
    }),
  );
  await started.promise;
  const leaving = new AbortController();
  const waiting = ask(ports('cancelled'), leaving.signal);
  await delay(SELECT_MS * 5);
  finish.resolve();
  await first;
  leaving.abort();
  await assert.rejects(waiting);
  assert.equal((await ask(ports('next'))).result, 'next');
  assert.deepEqual(order, ['first', 'next']);
});

void test('a question that leaves the seller it was given does not keep it', async (t) => {
  const { ask, order, ports, nodeIds } = await sellers(t, 2);
  const started = batchDeferred<void>();
  const finish = batchDeferred<void>();
  const first = ask(
    ports('first', async () => {
      started.resolve();
      await finish.promise;
    }),
  );
  await started.promise;
  const moved = batchDeferred<string>();
  const freed = batchDeferred<void>();
  const route = ports('moving', async (nodeId) => {
    moved.resolve(nodeId);
    await freed.promise;
  });
  let refusals = 0;
  const moving = ask({
    ...route,
    select: async (excluded, signal, policy) => {
      const winner = await route.select(excluded, signal, policy);
      if (winner.nodeId === nodeIds[1] && refusals++ === 0)
        throw new UnsentSellerBusyError(winner.nodeId, true);
      if (policy.pinnedNodeId === nodeIds[0])
        throw new UnsentSellerBusyError(winner.nodeId, true);
      return winner;
    },
  });
  await delay(SELECT_MS * 5);
  finish.resolve();
  await first;
  assert.equal(await moved.promise, nodeIds[1]);
  const next = ask(ports('next'), AbortSignal.timeout(1000));
  await Promise.allSettled([next]).finally(() => freed.resolve());
  assert.equal((await next).result, 'next');
  assert.equal((await moving).result, 'moving');
  assert.deepEqual(order, ['first', 'moving', 'next']);
});
