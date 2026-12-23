import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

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
    sellerWait: (active) => active && waiting.resolve(),
  });
  await Promise.race([waiting.promise, second]);
  finish.resolve();
  await first;
  assert.equal((await second).result, b);
});

void test('a question that finds the healthy seller busy waits for it, not for one in doubt', async (t) => {
  const { a, b, doubtful, selections, paid, ports, ask } = await sellers(t);
  doubtful.add(b);
  const steps: string[] = [];
  const answering = batchDeferred<void>();
  t.after(() => answering.resolve());
  const questions = ['first', 'second'].map((question) => {
    const { doubtful: doubts, select } = reviewedSelection(
      ports.select,
      async () => [b],
      () => {
        steps.push('review');
        return new Promise(() => {});
      },
    );
    return ask(undefined, {
      ...ports,
      select: async (excluded, signal, policy) => {
        const avoid = await doubts!();
        const others = new Set([...excluded, ...avoid]);
        return select(others, signal, policy).catch(() =>
          select(excluded, signal, policy),
        );
      },
      sellerWait: (waiting) => {
        if (waiting) answering.resolve();
      },
      paid: async (winner, ...rest) => {
        steps.push(question);
        await bounded(answering.promise, rest[0]);
        return ports.paid(winner, ...rest);
      },
    });
  });
  const answers = await Promise.all(questions);
  assert.deepEqual(
    answers.map(({ result }) => result),
    [a, a],
  );
  assert.deepEqual(steps, ['first', 'second']);
  assert.ok(selections.every((excluded) => excluded.includes(b)));
  assert.deepEqual(paid, [a, a]);
});
