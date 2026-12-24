import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { reviewedSelection } from '@gyblos/buyer/session-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import {
  createBuyerRouter,
  type BuyerRoutePorts,
  type BuyerRouteScope,
} from '@gyblos/node/buyer-routing';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { bounded } from '@gyblos/node/operation';

import { batchDeferred } from './support/batch-deferred';
import { multisellerSession } from './support/multiseller-session';

const WAIT_MS = 5000;
const HIGH = {
  inputAtomicPerMtok: '9000000',
  outputAtomicPerMtok: '9000000',
};

class NoSeller extends Error {}

async function sellers(
  t: TestContext,
  routing: Partial<ReturnType<typeof parseBuyerRoutingPolicy>> = {},
  pinned = false,
) {
  const source = await multisellerSession();
  const [cheap, dear] = [
    await source.offers[0]!.quote(1),
    await source.offers[1]!.quote(2, {
      prices: {
        inputAtomicPerMtok: '8000000',
        outputAtomicPerMtok: '8000000',
      },
    }),
  ];
  const [a, b] = [cheap.offer.nodeId, dear.offer.nodeId];
  const doubtful = new Set<string>();
  const selections: string[][] = [];
  const paid: string[] = [];
  const router = createBuyerRouter({
    now: source.a.now,
    policy: parseBuyerRoutingPolicy(routing),
    pinnedNodeId: pinned ? a : undefined,
    priceCeilings: HIGH,
    unresolved: async (nodeId) => doubtful.has(nodeId),
    reference: async () => cheap.offer.prices,
    noCandidates: (error) => error instanceof NoSeller,
  });
  t.after(async () => {
    await router.close();
    await source.close();
  });
  const offered = [cheap, dear];
  const ports: BuyerRoutePorts<string> = {
    select: async (excluded, _signal, route) => {
      selections.push([...excluded]);
      const quote = offered.find(
        ({ offer }) =>
          !excluded.has(offer.nodeId) &&
          (route.pinnedNodeId ?? offer.nodeId) === offer.nodeId,
      );
      if (!quote) throw new NoSeller();
      return { nodeId: quote.offer.nodeId, quote };
    },
    free: async () => assert.fail('priced quotes only'),
    paid: async (winner) => {
      paid.push(winner.nodeId);
      return winner.nodeId;
    },
  };
  const ask = (scope?: BuyerRouteScope, changed = ports) =>
    router.execute(changed, AbortSignal.timeout(WAIT_MS), scope);
  return { a, b, doubtful, selections, paid, offered, ports, ask };
}

void test('an automatic question leaves a doubtful seller for a dearer one within the same limits', async (t) => {
  const { a, b, doubtful, paid, ask } = await sellers(t);
  doubtful.add(a);
  assert.equal((await ask()).result, b);
  assert.deepEqual(paid, [b]);
});

void test('a doubtful seller that is not part of the question is never asked about', async (t) => {
  const { a, b, doubtful, ask } = await sellers(t);
  doubtful.add(b);
  assert.equal((await ask()).result, a);
});

void test('an automatic question explains the doubt when the doubtful seller is the only one', async (t) => {
  const { a, doubtful, offered, paid, ask } = await sellers(t);
  offered.pop();
  doubtful.add(a);
  await assert.rejects(ask(), { code: PAID_BUYER_CODES.UNRESOLVED });
  assert.deepEqual(paid, []);
});

void test('a question pinned to a doubtful seller explains the doubt before any quote', async (t) => {
  const { a, doubtful, selections, ask } = await sellers(t, {}, true);
  doubtful.add(a);
  await assert.rejects(ask(), { code: PAID_BUYER_CODES.UNRESOLVED });
  assert.deepEqual(selections, []);
});

void test('a question that chose its seller by hand looks only at that seller', async (t) => {
  const { a, b, doubtful, selections, ask } = await sellers(t);
  doubtful.add(a);
  await assert.rejects(ask({ key: 'model', nodeId: a }), {
    code: PAID_BUYER_CODES.UNRESOLVED,
  });
  assert.deepEqual(selections, []);
  assert.equal((await ask({ key: 'model', nodeId: b })).result, b);
});

void test('a question waiting for a seller that becomes doubtful continues with another seller', async (t) => {
  const { a, b, doubtful, ports, ask } = await sellers(t, {
    onBusy: BUYER_BUSY_POLICIES.WAIT,
    queueWaitMs: WAIT_MS,
  });
  const entered = batchDeferred<void>();
  const finish = batchDeferred<void>();
  t.after(() => finish.resolve());
  const first = assert.rejects(
    ask(undefined, {
      ...ports,
      paid: async () => {
        entered.resolve();
        await finish.promise;
        doubtful.add(a);
        throw new Error('Synthetic uncertain first request');
      },
    }),
  );
  await entered.promise;
  const waiting = batchDeferred<void>();
  const second = ask(undefined, {
    ...ports,
    select: async (...args) => {
      const winner = await ports.select(...args);
      waiting.resolve();
      return winner;
    },
  });
  await Promise.race([waiting.promise, second]);
  await setImmediate();
  finish.resolve();
  await first;
  assert.equal((await second).result, b);
});

for (const [name, clears] of [
  ['waits for it, not for one in doubt', false],
  ['asks the one in doubt whose review ends at once', true],
] as const)
  void test(`a question that finds the healthy seller busy ${name}`, async (t) => {
    const { a, b, doubtful, selections, paid, ports, ask } = await sellers(t);
    doubtful.add(b);
    const steps: string[] = [];
    const answering = batchDeferred<void>();
    t.after(() => answering.resolve());
    const review = async () => {
      steps.push('review');
      if (!clears) {
        void setImmediate().then(() => answering.resolve());
        return new Promise<boolean>(() => {});
      }
      return !doubtful.delete(b);
    };
    const questions = ['first', 'second'].map((question) => {
      const { doubtful: doubts, select } = reviewedSelection(
        ports.select,
        async () => [...doubtful],
        review,
      );
      return ask(undefined, {
        ...ports,
        select: async (excluded, signal, policy) => {
          const others = new Set([...excluded, ...(await doubts!())]);
          return select(others, signal, policy).catch(() =>
            select(excluded, signal, policy),
          );
        },
        paid: async (winner, ...rest) => {
          steps.push(question);
          if (winner.nodeId === a) await bounded(answering.promise, rest[0]);
          return ports.paid(winner, ...rest);
        },
      });
    });
    const second = await questions[1]!;
    answering.resolve();
    assert.equal((await questions[0]!).result, a);
    assert.equal(second.result, clears ? b : a);
    assert.deepEqual(steps, ['first', 'review', 'second']);
    assert.deepEqual(new Set(paid), new Set([a, clears ? b : a]));
    assert.equal(paid.length, 2);
    assert.equal(
      selections.some((excluded) => !excluded.includes(b)),
      clears,
    );
  });
