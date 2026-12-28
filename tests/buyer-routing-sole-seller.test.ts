import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { BUYER_ROUTING_CODES } from '@gyblos/core/constants';
import type { BuyerQuoteWinner } from '@gyblos/node/buyer-quote-execution';
import {
  createBuyerRouter,
  UnsentSellerBusyError,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';
import { BUYER_PAID_TIMEOUTS } from '@gyblos/node/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { batchDeferred } from './support/batch-deferred';
import { multisellerSession } from './support/multiseller-session';

class NoSeller extends Error {}

async function soleSeller(pinned = false) {
  const source = await multisellerSession();
  const quote = await source.offers[0]!.quote(1);
  const nodeId = quote.offer.nodeId;
  const router = createBuyerRouter({
    now: source.a.now,
    policy: parseBuyerRoutingPolicy(undefined),
    pinnedNodeId: pinned ? nodeId : undefined,
    priceCeilings: {
      inputAtomicPerMtok: '9000000',
      outputAtomicPerMtok: '9000000',
    },
    unresolved: async () => false,
    reference: async () => quote.offer.prices,
    noCandidates: (error) => error instanceof NoSeller,
  });
  const order: string[] = [];
  const entered = batchDeferred<void>();
  const ports = (name: string, gate?: Promise<void>) =>
    ({
      select: async (excluded) => {
        if (excluded.has(nodeId)) throw new NoSeller();
        return { nodeId, quote };
      },
      free: async () => assert.fail('priced quotes only'),
      paid: async (_winner, _signal, sending) => {
        sending?.();
        order.push(name);
        entered.resolve();
        await gate;
        return name;
      },
    }) satisfies BuyerRoutePorts<string>;
  return {
    router,
    clock: source.a,
    ports,
    order,
    entered: entered.promise,
    close: async () => {
      await router.close();
      await source.close();
    },
  };
}

for (const pinned of [false, true])
  void test(`concurrent requests to the ${pinned ? 'pinned' : 'only'} busy seller wait their turn instead of failing`, async (t) => {
    const host = await soleSeller(pinned);
    t.after(host.close);
    const release = batchDeferred<void>();
    t.after(() => release.resolve());
    const first = host.router.execute(
      host.ports('first', release.promise),
      AbortSignal.timeout(5000),
    );
    await host.entered;
    const second = host.router.execute(
      host.ports('second'),
      AbortSignal.timeout(5000),
    );
    await new Promise((done) => setTimeout(done, 50));
    assert.deepEqual(host.order, ['first']);
    release.resolve();
    assert.equal((await first).result, 'first');
    assert.equal((await second).result, 'second');
    assert.deepEqual(host.order, ['first', 'second']);
  });

void test('a request resumes its busy seller at once without waiting for a missing one', async (t) => {
  const host = await soleSeller();
  t.after(host.close);
  const release = batchDeferred<void>();
  t.after(() => release.resolve());
  const first = host.router.execute(
    host.ports('first', release.promise),
    AbortSignal.timeout(5000),
  );
  await host.entered;
  const second = host.router.execute(
    { ...host.ports('second'), relist: async () => assert.fail('waited') },
    AbortSignal.timeout(5000),
  );
  await new Promise((done) => setTimeout(done, 50));
  release.resolve();
  await first;
  assert.equal((await second).result, 'second');
});

void test('a request waiting for the only busy seller ends with its own cancellation', async (t) => {
  const host = await soleSeller();
  t.after(host.close);
  const release = batchDeferred<void>();
  t.after(() => release.resolve());
  const first = host.router.execute(
    host.ports('first', release.promise),
    AbortSignal.timeout(5000),
  );
  await host.entered;
  const abort = new AbortController();
  const waiting = host.router.execute(host.ports('second'), abort.signal);
  await new Promise((done) => setTimeout(done, 20));
  const reason = new Error('cancelled by its caller');
  abort.abort(reason);
  await assert.rejects(waiting, (error) => error === reason);
  release.resolve();
  await first;
  assert.deepEqual(host.order, ['first']);
});

function remoteBusy(
  host: Awaited<ReturnType<typeof soleSeller>>,
  busyAnswers: number,
  waitable = true,
) {
  const base = host.ports('after busy');
  const state = { calls: 0 };
  const ports = {
    ...base,
    paid: async (
      winner: BuyerQuoteWinner,
      signal: AbortSignal,
      sending?: () => void,
    ): Promise<string | undefined> => {
      state.calls++;
      if (state.calls <= busyAnswers)
        throw new UnsentSellerBusyError(winner.nodeId, waitable);
      return base.paid(winner, signal, sending);
    },
  } satisfies BuyerRoutePorts<string>;
  return { ports, state };
}

for (const pinned of [false, true])
  void test(`a request to the ${pinned ? 'pinned' : 'only'} seller that answers busy before payment waits for it under reroute`, async (t) => {
    const host = await soleSeller(pinned);
    t.after(host.close);
    const { ports, state } = remoteBusy(host, 1);
    const done = await host.router.execute(ports, AbortSignal.timeout(5000));
    assert.equal(done.result, 'after busy');
    assert.equal(state.calls, 2);
  });

void test('a request waiting for the only seller that keeps answering busy ends with its own cancellation', async (t) => {
  const host = await soleSeller();
  t.after(host.close);
  const { ports, state } = remoteBusy(host, Number.POSITIVE_INFINITY);
  const abort = new AbortController();
  const waiting = host.router.execute(ports, abort.signal);
  await new Promise((done) => setTimeout(done, 50));
  const reason = new Error('cancelled by its caller');
  abort.abort(reason);
  await assert.rejects(waiting, (error) => error === reason);
  assert.ok(state.calls >= 1);
  assert.deepEqual(host.order, []);
});

void test('a question that its only seller refuses again and again ends as busy before its own time runs out', async (t) => {
  const host = await soleSeller();
  t.after(host.close);
  const started = host.clock.now();
  const sent: number[] = [];
  await assert.rejects(
    host.router.execute(
      {
        ...host.ports('refused'),
        paid: async ({ nodeId }, _signal, sending) => {
          sending?.();
          sent.push(host.clock.now() - started);
          host.clock.time(host.clock.now() + 80_000);
          throw new UnsentSellerBusyError(nodeId, true);
        },
      },
      AbortSignal.timeout(15_000),
    ),
    { code: BUYER_ROUTING_CODES.BUSY },
  );
  assert.deepEqual(sent, [0, 80_000]);
  assert.ok(
    host.clock.now() - started < BUYER_PAID_TIMEOUTS.requestMs,
    'the busy answer must come before the time of the question ends',
  );
});

for (const unreached of [false, true])
  void test(`a first seller that ${unreached ? 'cannot be reached' : 'refuses'} only after a long opening still lets another seller answer`, async (t) => {
    const source = await multisellerSession();
    t.after(source.close);
    const first = await source.offers[0]!.quote(1);
    const second = await source.offers[1]!.quote(2);
    const router = createBuyerRouter({
      now: source.a.now,
      policy: parseBuyerRoutingPolicy(undefined),
      priceCeilings: {
        inputAtomicPerMtok: '9000000',
        outputAtomicPerMtok: '9000000',
      },
      unresolved: async () => false,
      reference: async () => first.offer.prices,
      noCandidates: (error) => error instanceof NoSeller,
    });
    t.after(() => router.close());
    const done = await router.execute(
      {
        select: async (excluded) => {
          for (const quote of [first, second])
            if (!excluded.has(quote.offer.nodeId))
              return { nodeId: quote.offer.nodeId, quote };
          throw new NoSeller();
        },
        free: async () => assert.fail('priced quotes only'),
        paid: async ({ nodeId }, _signal, sending) => {
          sending?.();
          if (nodeId !== first.offer.nodeId) return 'second';
          source.a.time(source.a.now() + BUYER_PAID_TIMEOUTS.requestMs - 1);
          throw new UnsentSellerBusyError(nodeId, true, unreached);
        },
      },
      AbortSignal.timeout(8000),
    );
    assert.equal(done.result, 'second');
  });

for (const said of [true, false])
  void test(`when no seller can be reached any more, the question ends as ${said ? 'busy if other sellers said so before' : 'not reached if none was busy'}`, async (t) => {
    const host = await soleSeller();
    t.after(host.close);
    const { clock } = host;
    const base = host.ports('refused');
    const { quote } = await base.select(new Set());
    const sellers = ['first', 'second', 'third'];
    const asked: string[] = [];
    await assert.rejects(
      host.router.execute(
        {
          ...base,
          select: async (excluded) => {
            const nodeId = sellers.find((id) => !excluded.has(id));
            if (!nodeId) throw new NoSeller();
            return { nodeId, quote };
          },
          paid: async ({ nodeId }) => {
            const unreached = !said || asked.includes(nodeId);
            asked.push(nodeId);
            if (asked.length === sellers.length * 2)
              clock.time(clock.now() + BUYER_PAID_TIMEOUTS.requestMs - 1);
            throw new UnsentSellerBusyError(nodeId, true, unreached);
          },
        },
        AbortSignal.timeout(20_000),
      ),
      { code: said ? BUYER_ROUTING_CODES.BUSY : PAID_EXECUTION_CODES.PEER },
    );
    assert.deepEqual(asked, [...sellers, ...sellers]);
  });

void test('a question refused after a long opening by the only seller, which then gives no price either, ends as busy at once', async (t) => {
  const host = await soleSeller();
  t.after(host.close);
  const base = host.ports('refused');
  let refused = false;
  let asked = 0;
  await assert.rejects(
    host.router.execute(
      {
        ...base,
        select: async (excluded) => {
          const winner = await base.select(excluded);
          if (!refused) return winner;
          asked++;
          throw new UnsentSellerBusyError(winner.nodeId, true);
        },
        paid: async ({ nodeId }) => {
          refused = true;
          const { clock } = host;
          clock.time(clock.now() + BUYER_PAID_TIMEOUTS.requestMs - 1);
          throw new UnsentSellerBusyError(nodeId, true);
        },
      },
      AbortSignal.timeout(6000),
    ),
    { code: BUYER_ROUTING_CODES.BUSY },
  );
  assert.equal(asked, 0);
});

void test('a sole seller that can never take the request still ends busy without waiting', async (t) => {
  const host = await soleSeller();
  t.after(host.close);
  const { ports, state } = remoteBusy(host, 1, false);
  await assert.rejects(
    host.router.execute(ports, AbortSignal.timeout(5000)),
    (error) => error instanceof NoSeller,
  );
  assert.equal(state.calls, 1);
});

void test('a seller that answers busy before payment is still rerouted when another seller is available', async (t) => {
  const source = await multisellerSession();
  t.after(source.close);
  const first = await source.offers[0]!.quote(1);
  const second = await source.offers[1]!.quote(2);
  const router = createBuyerRouter({
    now: source.a.now,
    policy: parseBuyerRoutingPolicy(undefined),
    priceCeilings: {
      inputAtomicPerMtok: '9000000',
      outputAtomicPerMtok: '9000000',
    },
    unresolved: async () => false,
    reference: async () => first.offer.prices,
    noCandidates: (error) => error instanceof NoSeller,
  });
  t.after(() => router.close());
  const called: string[] = [];
  const done = await router.execute(
    {
      select: async (excluded) => {
        for (const quote of [first, second])
          if (!excluded.has(quote.offer.nodeId))
            return { nodeId: quote.offer.nodeId, quote };
        throw new NoSeller();
      },
      free: async () => assert.fail('priced quotes only'),
      paid: async (winner, _signal, sending) => {
        called.push(winner.nodeId);
        if (winner.nodeId === first.offer.nodeId)
          throw new UnsentSellerBusyError(winner.nodeId, true);
        sending?.();
        return 'rerouted';
      },
    },
    AbortSignal.timeout(5000),
  );
  assert.equal(done.result, 'rerouted');
  assert.deepEqual(called, [first.offer.nodeId, second.offer.nodeId]);
});

void test('a request deferred by two busy sellers retries the first one when it frees up', async (t) => {
  const source = await multisellerSession();
  t.after(source.close);
  const first = await source.offers[0]!.quote(1);
  const second = await source.offers[1]!.quote(2);
  const router = createBuyerRouter({
    now: source.a.now,
    policy: parseBuyerRoutingPolicy(undefined),
    priceCeilings: {
      inputAtomicPerMtok: '9000000',
      outputAtomicPerMtok: '9000000',
    },
    unresolved: async () => false,
    reference: async () => first.offer.prices,
    noCandidates: (error) => error instanceof NoSeller,
  });
  t.after(() => router.close());
  const called: string[] = [];
  const done = await router.execute(
    {
      select: async (excluded) => {
        for (const quote of [first, second])
          if (!excluded.has(quote.offer.nodeId))
            return { nodeId: quote.offer.nodeId, quote };
        throw new NoSeller();
      },
      free: async () => assert.fail('priced quotes only'),
      paid: async (winner, _signal, sending) => {
        const name = winner.nodeId === first.offer.nodeId ? 'A' : 'B';
        called.push(name);
        if (name === 'B' || called.length === 1)
          throw new UnsentSellerBusyError(winner.nodeId, true);
        sending?.();
        return 'A';
      },
    },
    AbortSignal.timeout(8000),
  );
  assert.equal(done.result, 'A');
  assert.deepEqual(called, ['A', 'B', 'A']);
});
