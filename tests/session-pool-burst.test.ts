import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';

async function burstFixture(t: TestContext, width: number) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const f = await multisellerLoopback(
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    true,
    width,
  );
  for (const { root } of f.rigs)
    cleanup.defer(() => rm(root, { recursive: true, force: true }));
  cleanup.defer(f.close);
  for (const offers of f.offers) configureBlockEngine(offers);
  return { f, cleanup };
}

void test(
  'C03 cold and warm siblings reach independent holds before an earlier sibling can dispatch',
  { timeout: 30000 },
  async (t) => {
    const width = 3;
    const { f, cleanup } = await burstFixture(t, width);
    const offers = f.offers[0]!;
    const engine = offers.live.engine;
    const generate = engine.generate.bind(engine);
    const preparing = new Set<string>();
    let full = batchDeferred<void>();
    let release = batchDeferred<void>();
    engine.generate = async (input) => {
      await release.promise;
      return generate(input);
    };
    const pool = createBuyerSessionPool({
      ...f.options,
      meter: blockTestMeter,
      openingSupportsBlocks: true,
      beforeInference: async (requestId) => {
        preparing.add(requestId);
        if (preparing.size === width) full.resolve();
        if (preparing.size > 1) await release.promise;
      },
    });
    cleanup.defer(() => pool.close());
    cleanup.defer(() => release.resolve());
    for (const round of [0, 1]) {
      preparing.clear();
      full = batchDeferred<void>();
      release = batchDeferred<void>();
      const quotes = await Promise.all(
        Array.from({ length: width + 1 }, (_, index) =>
          offers.quote(round * (width + 1) + index + 1, { blockWindow: width }),
        ),
      );
      const batch = quotes.slice(0, width);
      const all = Promise.allSettled(
        batch.map((quote) => pool.execute(quote, offers.input, t.signal)),
      );
      try {
        await Promise.race([
          full.promise,
          all,
          delay(5000, undefined, { ref: false }),
        ]);
        assert.equal(
          preparing.size,
          width,
          'A sibling waited for another pre-dispatch hold',
        );
        assert.ok(batch.every(({ offer }) => preparing.has(offer.requestId)));
        await assert.rejects(
          pool.execute(quotes[width]!, offers.input, t.signal),
          { code: SESSION_CODES.BUSY },
        );
      } finally {
        release.resolve();
        await all;
      }
      for (const result of await all) assert.equal(result.status, 'fulfilled');
      const snapshot = f.a.seller().snapshot();
      assert.equal(snapshot.reservedAtomic, '0');
      assert.equal(snapshot.cumulativeAtomic, String((round + 1) * width * 80));
      assert.deepEqual(f.a.calls, ['deposit']);
    }
  },
);

void test(
  'C03 a late arrival waits behind the preparation limit while another seller finishes',
  { timeout: 30000 },
  async (t) => {
    const width = BATCH_SESSION_DEFAULTS.maxPendingOperations / 2 + 2;
    const { f, cleanup } = await burstFixture(t, width);
    const offers = f.offers[0]!;
    const other = f.offers[1]!;
    const quotes = await Promise.all(
      Array.from({ length: width }, (_, i) =>
        offers.quote(i + 1, { blockWindow: width }),
      ),
    );
    const independent = await other.quote(width + 1, { blockWindow: width });
    const full = batchDeferred<void>();
    const release = batchDeferred<void>();
    const preparing = new Set<string>();
    const engine = offers.live.engine;
    const generate = engine.generate.bind(engine);
    engine.generate = async (input) => {
      await release.promise;
      return generate(input);
    };
    const pool = createBuyerSessionPool({
      ...f.options,
      meter: blockTestMeter,
      openingSupportsBlocks: true,
      beforeInference: async (id) => {
        if (id === independent.offer.requestId) return;
        preparing.add(id);
        if (preparing.size === width - 1) full.resolve();
        if (preparing.size > 1) await release.promise;
      },
    });
    cleanup.defer(() => pool.close());
    cleanup.defer(() => release.resolve());
    const start = (quote: (typeof quotes)[number]) =>
      pool.execute(quote, offers.input, t.signal);
    const first = Promise.allSettled(quotes.slice(0, -1).map(start));
    const late = quotes[width - 1]!;
    await Promise.race([full.promise, first]);
    assert.equal(preparing.size, width - 1);
    const last = Promise.allSettled([start(late)]);
    try {
      await pool.execute(independent, other.input, t.signal);
      assert.equal(preparing.has(late.offer.requestId), false);
    } finally {
      release.resolve();
      await Promise.all([first, last]);
    }
    for (const result of [...(await first), ...(await last)])
      assert.equal(result.status, 'fulfilled');
    assert.equal(preparing.size, width);
    assert.equal(f.a.seller().snapshot().reservedAtomic, '0');
    assert.equal(f.a.seller().snapshot().cumulativeAtomic, String(width * 80));
    assert.deepEqual(f.a.calls, ['deposit']);
    assert.deepEqual(f.b.calls, ['deposit']);
  },
);
