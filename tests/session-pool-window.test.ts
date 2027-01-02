import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import {
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';

void test(
  'application pool retains the durable seller marker until both signed streams finish',
  { timeout: 30000 },
  async (t) => {
    const f = await multisellerLoopback(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      2,
    );
    const offers = f.offers[0]!;
    configureBlockEngine(offers);
    const pool = createBuyerSessionPool({
      ...f.options,
      meter: blockTestMeter,
    });
    const resume = batchDeferred<void>();
    const started = batchDeferred<void>();
    t.after(async () => {
      resume.resolve();
      await pool.close();
      await f.close();
    });
    const warm = await pool.execute(
      await offers.quote(1),
      offers.input,
      t.signal,
    );
    const a = await offers.quote(2);
    const first = pool.execute(a, offers.input, t.signal, async () => {
      started.resolve();
      await resume.promise;
    });
    try {
      await Promise.race([started.promise, first]);
      const { terms } = f.a;
      const eligibility = (owned: boolean) =>
        paidChannelEligibility(
          { GYBLOS_HOME: join(f.a.root, 'multi') },
          {
            payer: terms.buyer,
            network: terms.network,
            mint: terms.mint,
            nodeId: terms.sellerNodeId,
            owner: terms.owner,
            activeRequest: owned ? pool.ownsRequest : undefined,
          },
          f.a.now,
          async () => SESSION_STATES.OPEN,
          t.signal,
        );
      assert.equal(
        (await eligibility(false)).blocker,
        SESSION_CODES.STATUS_UNKNOWN,
      );
      assert.equal((await eligibility(true)).blocker, null);
      const b = await pool.execute(
        await offers.quote(3),
        offers.input,
        t.signal,
      );
      assert.equal(b.approval.approvedAtomic, warm.approval.approvedAtomic);
      assert.equal(
        (await f.options.inspect())[0]?.requestId,
        a.offer.requestId,
      );
    } finally {
      resume.resolve();
      await first;
    }
    assert.equal((await f.options.inspect())[0]?.requestId, null);
    assert.deepEqual(f.a.calls, ['deposit']);
  },
);

void test(
  'stopping the original pool request leaves the second stream in control of the same channel',
  { timeout: 30000 },
  async (t) => {
    const f = await multisellerLoopback(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      2,
    );
    const offers = f.offers[0]!;
    configureBlockEngine(offers);
    const pool = createBuyerSessionPool({
      ...f.options,
      meter: blockTestMeter,
    });
    const resume = batchDeferred<void>();
    const started = batchDeferred<void>();
    const joined = batchDeferred<void>();
    const stop = new AbortController();
    t.after(async () => {
      stop.abort();
      resume.resolve();
      await pool.close();
      await f.close();
    });
    await pool.execute(await offers.quote(1), offers.input, t.signal);
    const a = await offers.quote(2);
    const first = pool.execute(a, offers.input, stop.signal, async () => {
      started.resolve();
      await new Promise<void>((resolve) =>
        stop.signal.addEventListener('abort', () => resolve(), { once: true }),
      );
    });
    const rejected = assert.rejects(first);
    await Promise.race([started.promise, first]);
    const b = await offers.quote(3);
    const { nodeId, requestId } = b.offer;
    const second = pool.execute(b, offers.input, t.signal, async () => {
      joined.resolve();
      await resume.promise;
    });
    try {
      await Promise.race([joined.promise, second]);
      stop.abort();
      await rejected;
      assert.equal(pool.opensSeller(nodeId), true);
      assert.equal(pool.ownsRequest(requestId, nodeId), true);
      assert.equal(
        (await f.options.inspect())[0]?.requestId,
        a.offer.requestId,
      );
    } finally {
      resume.resolve();
      await second;
    }
    assert.equal(pool.opensSeller(nodeId), false);
    assert.equal(pool.ownsRequest(requestId, nodeId), false);
    assert.equal((await f.options.inspect())[0]?.requestId, null);
    assert.equal((await second).approval.approvedAtomic, '80');
    assert.equal(
      (await pool.execute(await offers.quote(4), offers.input, t.signal))
        .approval.approvedAtomic,
      '80',
    );
    assert.deepEqual(f.a.calls, ['deposit']);
  },
);

for (const warm of [false, true])
  void test(
    'C02 queued streams fill the negotiated window, warm=' + String(warm),
    { timeout: 30000 },
    async (t) => {
      const size = 4;
      const f = await multisellerLoopback(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        true,
        size,
      );
      const offers = f.offers[0]!;
      configureBlockEngine(offers);
      const pool = createBuyerSessionPool({
        ...f.options,
        meter: blockTestMeter,
      });
      const release = batchDeferred<void>();
      t.after(async () => {
        release.resolve();
        await pool.close();
        await f.close();
      });
      if (warm)
        await pool.execute(await offers.quote(1), offers.input, t.signal);
      const quotes = await Promise.all(
        Array.from({ length: size }, (_, i) => offers.quote(i + 2)),
      );
      const entered = new Set<number>();
      const full = batchDeferred<void>();
      const jobs = quotes.map((quote, i) =>
        pool.execute(quote, offers.input, t.signal, async () => {
          entered.add(i);
          if (entered.size === size) full.resolve();
          await release.promise;
        }),
      );
      const all = Promise.allSettled(jobs);
      try {
        await Promise.race([
          full.promise,
          all,
          new Promise<void>((resolve) => setTimeout(resolve, 4000).unref()),
        ]);
        assert.equal(entered.size, size);
        assert.equal(
          f.a.seller().snapshot().reservedAtomic,
          String(size * 168),
        );
        await assert.rejects(
          pool.execute(await offers.quote(8), offers.input, t.signal),
          { code: SESSION_CODES.BUSY },
        );
      } finally {
        release.resolve();
        await all;
      }
      assert.ok(
        (await all).every(
          (r) =>
            r.status === 'fulfilled' &&
            r.value.approval.approvedAtomic === '80',
        ),
      );
      assert.equal(f.a.seller().snapshot().reservedAtomic, '0');
      assert.equal(
        f.a.seller().snapshot().cumulativeAtomic,
        warm ? '400' : '320',
      );
      assert.deepEqual(f.a.calls, ['deposit']);
      assert.equal((await f.options.inspect())[0]?.requestId, null);
    },
  );

void test(
  'C02 fast consumers drain a burst without racing a pending approval',
  { timeout: 60000 },
  async (t) => {
    const f = await multisellerLoopback(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      8,
    );
    const offers = f.offers[0]!;
    configureBlockEngine(offers);
    const pool = createBuyerSessionPool({
      ...f.options,
      meter: blockTestMeter,
      openingSupportsBlocks: true,
    });
    t.after(async () => {
      await pool.close();
      await f.close();
    });
    const quotes = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        offers.quote(i + 1, { blockWindow: 8 }),
      ),
    );
    const results = await Promise.allSettled(
      quotes.map((q) =>
        pool.execute(q, offers.input, t.signal, async () => {}),
      ),
    );
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 12);
    assert.equal(f.a.seller().snapshot().reservedAtomic, '0');
    assert.equal(f.a.seller().snapshot().cumulativeAtomic, '960');
    assert.deepEqual(f.a.calls, ['deposit']);
  },
);

for (const stream of [true, false])
  void test(
    'C02 dispatch before the first token, streaming=' + String(stream),
    { timeout: 30000 },
    async (t) => {
      const width = 4;
      const f = await multisellerLoopback(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        true,
        width,
      );
      const offers = f.offers[0]!;
      configureBlockEngine(offers);
      const engine = offers.live.engine;
      const generate = engine.generate.bind(engine);
      let full = batchDeferred<void>();
      let release = batchDeferred<void>();
      let entered = 0;
      engine.generate = async (input) => {
        if (++entered === width) full.resolve();
        await release.promise;
        return generate(input);
      };
      const pool = createBuyerSessionPool({
        ...f.options,
        meter: blockTestMeter,
        openingSupportsBlocks: true,
      });
      t.after(async () => {
        release.resolve();
        await pool.close();
        await f.close();
      });
      for (let round = 0; round < 3; round++) {
        full = batchDeferred<void>();
        release = batchDeferred<void>();
        entered = 0;
        const quotes = await Promise.all(
          Array.from({ length: width }, (_, i) =>
            offers.quote(round * width + i + 1, { blockWindow: width }),
          ),
        );
        const all = Promise.allSettled(
          quotes.map((q) =>
            pool.execute(
              q,
              offers.input,
              t.signal,
              stream ? async () => {} : undefined,
            ),
          ),
        );
        try {
          await Promise.race([
            full.promise,
            all,
            new Promise<void>((resolve) => setTimeout(resolve, 6000).unref()),
          ]);
          assert.equal(entered, width);
        } finally {
          release.resolve();
          await all;
        }
        for (const result of await all)
          assert.equal(result.status, 'fulfilled');
        assert.equal(
          f.a.seller().snapshot().cumulativeAtomic,
          String((round + 1) * 320),
        );
        assert.deepEqual(f.a.calls, ['deposit']);
      }
    },
  );
