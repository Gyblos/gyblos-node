import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import {
  createBuyerRouter,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';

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
