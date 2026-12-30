// Shared router decisions precede prompt execution, with bounded per-seller ownership and immutable prices.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import {
  BUYER_BUSY_POLICIES,
  BUYER_ROUTING_CODES,
} from '@gyblos/core/constants';
import {
  createBuyerRouter,
  UnsentSellerBusyError,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';
import { BUYER_PAID_TIMEOUTS } from '@gyblos/node/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { batchDeferred } from './support/batch-deferred';
import { multisellerSession } from './support/multiseller-session';

async function fixture(
  policy: unknown = undefined,
  pinned = false,
  now?: () => number,
  noCandidates?: () => boolean,
) {
  const source = await multisellerSession();
  const quotes = await Promise.all(
    source.offers.map((offer, index) => offer.quote(index + 1)),
  );
  const router = createBuyerRouter({
    now: now ?? source.a.now,
    policy: parseBuyerRoutingPolicy(policy),
    pinnedNodeId: pinned ? quotes[0]!.offer.nodeId : undefined,
    priceCeilings: {
      inputAtomicPerMtok: '9000000',
      outputAtomicPerMtok: '9000000',
    },
    unresolved: async () => false,
    noCandidates,
    reference: async () => quotes[0]!.offer.prices,
  });
  const ports: BuyerRoutePorts<string> = {
    select: async (excluded) => {
      const quote = quotes.find((quote) => !excluded.has(quote.offer.nodeId));
      assert.ok(quote);
      return { nodeId: quote.offer.nodeId, quote };
    },
    free: async () => assert.fail('priced quotes only'),
    paid: async (winner) => winner.nodeId,
  };
  return {
    source,
    quotes,
    router,
    ports,
    close: async () => {
      await router.close();
      await source.close();
    },
  };
}
void test('router redirects a locally busy winner before execution and preserves per-request prices', async (t) => {
  const host = await fixture();
  t.after(host.close);
  const entered = batchDeferred<void>();
  const finish = batchDeferred<void>();
  t.after(() => finish.resolve());
  const first = host.router.execute(
    {
      ...host.ports,
      paid: async (winner) => {
        entered.resolve();
        await finish.promise;
        return winner.nodeId;
      },
    },
    AbortSignal.timeout(3000),
  );
  await entered.promise;
  try {
    const second = await host.router.execute(
      {
        ...host.ports,
        select: async (...args) => {
          if (args[0].has(host.quotes[0]!.offer.nodeId))
            assert.deepEqual(
              args[2].priceCeilings,
              host.quotes[0]!.offer.prices,
            );
          return host.ports.select(...args);
        },
      },
      AbortSignal.timeout(3000),
    );
    assert.equal(second.result, host.quotes[1]!.offer.nodeId);
  } finally {
    finish.resolve();
    await first;
  }
});
void test('a refused request waits for its listing outside the selection queue', async (t) => {
  const host = await fixture();
  t.after(host.close);
  const waiting = batchDeferred<void>();
  const listed = batchDeferred<void>();
  t.after(() => listed.resolve());
  const refusal = new Error('synthetic refusal');
  let selections = 0;
  let relists = 0;
  const first = host.router.execute(
    {
      ...host.ports,
      select: async (...args) => {
        if (++selections === 1) throw refusal;
        return host.ports.select(...args);
      },
      relist: async (error) => {
        assert.equal(error, refusal);
        relists++;
        waiting.resolve();
        await listed.promise;
        return true;
      },
    },
    AbortSignal.timeout(3000),
  );
  await Promise.race([waiting.promise, first]);
  const second = await host.router.execute(
    host.ports,
    AbortSignal.timeout(3000),
  );
  assert.equal(second.result, host.quotes[0]!.offer.nodeId);
  listed.resolve();
  assert.equal((await first).result, host.quotes[0]!.offer.nodeId);
  assert.deepEqual({ selections, relists }, { selections: 2, relists: 1 });
});
void test('reject and a protected pin refuse a busy winner instead of selecting another seller', async (t) => {
  for (const policy of [{ onBusy: BUYER_BUSY_POLICIES.REJECT }, {}]) {
    const host = await fixture(policy, true);
    t.after(host.close);
    await assert.rejects(
      host.router.execute(
        {
          ...host.ports,
          paid: async (winner) => {
            throw new UnsentSellerBusyError(winner.nodeId);
          },
        },
        AbortSignal.timeout(3000),
      ),
      { code: BUYER_ROUTING_CODES.BUSY },
    );
  }
});
for (const [name, policy, asked] of [
  ['refuses to wait', { onBusy: BUYER_BUSY_POLICIES.REJECT }, 1],
  ['waited until its limit', {}, 2],
] as const)
  void test(`a buyer that ${name} says that a seller it could not connect to was not reached, not that it is busy`, async (t) => {
    let calls = 0;
    const host = await fixture(
      policy,
      true,
      () => (calls * BUYER_PAID_TIMEOUTS.requestMs) / 2,
      () => false,
    );
    t.after(host.close);
    await assert.rejects(
      host.router.execute(
        {
          ...host.ports,
          paid: async (winner) => {
            calls++;
            throw new UnsentSellerBusyError(winner.nodeId, true, true);
          },
        },
        AbortSignal.timeout(9000),
      ),
      { code: PAID_EXECUTION_CODES.PEER, neverSent: true },
    );
    assert.equal(calls, asked);
  });
void test('explicit pinned fallback removes the pin and remote preflight busy never executes the original prompt', async (t) => {
  const host = await fixture({ allowPinnedFallback: true }, true);
  t.after(host.close);
  let attempts = 0;
  const result = await host.router.execute(
    {
      ...host.ports,
      select: async (excluded, signal, policy) => {
        if (!excluded.size)
          throw new UnsentSellerBusyError(host.quotes[0]!.offer.nodeId);
        assert.equal(policy.pinnedNodeId, undefined);
        return host.ports.select(excluded, signal, policy);
      },
      paid: async (winner) => {
        attempts++;
        return winner.nodeId;
      },
    },
    AbortSignal.timeout(3000),
  );
  assert.equal(result.result, host.quotes[1]!.offer.nodeId);
  assert.equal(attempts, 1);
});
void test('a possibly sent failure ends the request without fallback', async (t) => {
  const host = await fixture();
  t.after(host.close);
  let attempts = 0;
  await assert.rejects(
    host.router.execute(
      {
        ...host.ports,
        paid: async () => {
          attempts++;
          throw new Error('Synthetic sent failure');
        },
      },
      AbortSignal.timeout(3000),
    ),
    /Synthetic sent failure/,
  );
  assert.equal(attempts, 1);
});

void test('a proven-unsent free failure cannot silently become a paid purchase with default fallback prices', async (t) => {
  const host = await fixture();
  t.after(host.close);
  host.quotes[0]!.offer.prices = {
    inputAtomicPerMtok: '0',
    outputAtomicPerMtok: '0',
  };
  host.quotes[0]!.offer.maxAtomic = '0';
  let paid = 0;
  await assert.rejects(
    host.router.execute(
      {
        ...host.ports,
        free: async () => undefined,
        paid: async () => {
          paid++;
          return 'unexpected paid purchase';
        },
      },
      AbortSignal.timeout(3000),
    ),
  );
  assert.equal(paid, 0);
});

void test('a pooled paid route keeps receiving verified progress after selection', async (t) => {
  const f = await fixture();
  t.after(f.close);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const result = await f.router.execute(
    {
      ...f.ports,
      paid: async (_winner, signal, sending, progress) => {
        sending?.();
        assert.ok(progress);
        for (let i = 0; i < 3; i++) {
          t.mock.timers.tick(90000);
          signal.throwIfAborted();
          progress();
        }
        return 'long answer';
      },
    },
    new AbortController().signal,
  );
  assert.equal(result.result, 'long answer');
});

void test('C02 negotiated routing keeps four paid owners and fences overflow', async (t) => {
  const f = await fixture();
  t.after(f.close);
  const router = createBuyerRouter({
    now: f.source.a.now,
    policy: parseBuyerRoutingPolicy(undefined),
    priceCeilings: f.quotes[0]!.offer.prices,
    sharing: () => true,
    windowSize: () => 4,
    unresolved: async () => false,
    reference: async () => undefined,
  });
  const release = batchDeferred<void>();
  const full = batchDeferred<void>();
  let n = 0;
  const run = () =>
    router.execute(
      {
        ...f.ports,
        paid: async (w) => {
          if (++n === 4) full.resolve();
          await release.promise;
          return w.nodeId;
        },
      },
      t.signal,
    );
  const calls = Array.from({ length: 4 }, run);
  const all = Promise.allSettled(calls);
  try {
    await Promise.race([
      full.promise,
      ...calls.map((p) => p.catch(() => undefined)),
      new Promise<void>((resolve) => setTimeout(resolve, 3000).unref()),
    ]);
    assert.equal(n, 4);
    await assert.rejects(run());
  } finally {
    release.resolve();
    await all;
    await router.close();
  }
  assert.ok((await all).every((r) => r.status === 'fulfilled'));
});

for (const onBusy of [BUYER_BUSY_POLICIES.WAIT, BUYER_BUSY_POLICIES.REROUTE]) {
  void test(
    'C02 a paid opening releases an already waiting call at verified dispatch for ' +
      onBusy,
    async (t) => {
      const f = await fixture();
      t.after(f.close);
      const first = f.quotes[0]!.offer;
      let shared = false;
      const router = createBuyerRouter({
        now: f.source.a.now,
        policy: parseBuyerRoutingPolicy({ onBusy }),
        pinnedNodeId: first.nodeId,
        priceCeilings: first.prices,
        sharing: (id) => id === first.nodeId && shared,
        windowSize: () => (shared ? 2 : 1),
        unresolved: async () => false,
        noCandidates: () => true,
        reference: async () => first.prices,
      });
      const open = batchDeferred<void>();
      const ready = batchDeferred<void>();
      const release = batchDeferred<void>();
      const entered: number[] = [];
      const ask = (n: number) =>
        router.execute(
          {
            ...f.ports,
            paid: async (winner, _, sending) => {
              entered.push(n);
              if (n === 1) {
                ready.resolve();
                await open.promise;
                shared = true;
              }
              sending?.();
              await release.promise;
              return winner.nodeId;
            },
          },
          AbortSignal.timeout(5000),
        );
      const pending = [ask(1)];
      try {
        await ready.promise;
        pending.push(ask(2));
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.deepEqual(entered, [1]);
        open.resolve();
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.deepEqual([...entered], [1, 2]);
        assert.equal(router.activeRequests(), 2);
      } finally {
        open.resolve();
        release.resolve();
        await Promise.allSettled(pending);
        await router.close();
      }
      assert.equal((await Promise.all(pending)).length, 2);
    },
  );
}
