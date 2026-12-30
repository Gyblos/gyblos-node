import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';

void test(
  'C02 cancelling the cold opener leaves 99 independent bounded outcomes and one deposit',
  { timeout: 160000 },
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
    const order: string[] = [];
    const original = f.a.seller().reserveBlocks.bind(f.a.seller());
    t.mock.method(
      f.a.seller(),
      'reserveBlocks',
      (...args: Parameters<typeof original>) => {
        order.push(args[0].requestId);
        return original(...args);
      },
    );
    const pool = createBuyerSessionPool({
      ...f.options,
      meter: blockTestMeter,
    });
    const ready = batchDeferred<void>();
    const release = batchDeferred<void>();
    const seller = f.a.seller();
    const open = seller.open.bind(seller);
    const gate = t.mock.method(
      seller,
      'open',
      async (...args: Parameters<typeof open>) => {
        const result = await open(...args);
        ready.resolve();
        await release.promise;
        return result;
      },
    );
    const stop = new AbortController();
    t.after(async () => {
      release.resolve();
      stop.abort();
      await pool.close();
      await f.close();
    });
    const quotes = await Promise.all(
      Array.from({ length: 100 }, (_, i) => offers.quote(i + 1)),
    );
    const first = pool.execute(quotes[0]!, offers.input, stop.signal);
    const cancelled = assert.rejects(first, () => stop.signal.aborted);
    const waiting = new AbortController();
    const rest = Promise.allSettled(
      quotes
        .slice(1)
        .map((quote, i) =>
          pool.execute(
            quote,
            offers.input,
            i === 1 ? waiting.signal : t.signal,
          ),
        ),
    );
    await Promise.race([ready.promise, first]);
    await assert.rejects(pool.execute(quotes[1]!, offers.input, t.signal), {
      code: SESSION_CODES.BUSY,
    });
    waiting.abort();
    const read = async () => {
      const rows = await f.options.inspect();
      assert.equal(rows.length, 1);
      return rows[0]!;
    };
    const opening = await read();
    assert.equal(opening.requestId, quotes[0]!.offer.requestId);
    assert.ok(opening.uncertain);
    assert.equal(offers.generations(), 0);
    assert.equal(gate.mock.callCount(), 1);
    gate.mock.restore();
    stop.abort();
    release.resolve();
    await cancelled;
    const outcomes = await rest;
    assert.equal(outcomes.length, 99);
    assert.equal(outcomes[1]?.status, 'rejected');
    const successes = outcomes.filter((row) => row.status === 'fulfilled');
    assert.equal(successes.length, 98);
    assert.ok(
      successes.every((row) => row.value.approval.approvedAtomic === '80'),
    );
    assert.equal(
      (await read()).stored?.snapshot.channelId,
      opening.stored?.snapshot.channelId,
    );
    assert.equal((await read()).stored?.snapshot.cumulativeAtomic, '7840');
    assert.equal(offers.generations(), 98);
    assert.deepEqual(
      order,
      quotes
        .slice(1)
        .filter((_, i) => i !== 1)
        .map((q) => q.offer.requestId),
    );
    assert.deepEqual(f.a.calls, ['deposit']);
  },
);

void test(
  'C02 opening backlog refuses overflow, drops expired work and leaves a different seller free',
  { timeout: 20000 },
  async (t) => {
    const f = await multisellerLoopback();
    const pool = createBuyerSessionPool(f.options);
    const ready = batchDeferred<void>();
    const release = batchDeferred<void>();
    const stop = new AbortController();
    t.after(async () => {
      release.resolve();
      stop.abort();
      await pool.close();
      await f.close();
    });
    const seller = f.a.seller();
    const open = seller.open.bind(seller);
    t.mock.method(seller, 'open', async (...args: Parameters<typeof open>) => {
      const result = await open(...args);
      ready.resolve();
      await release.promise;
      return result;
    });
    const offers = f.offers[0]!;
    const other = f.offers[1]!;
    const quotes = await Promise.all(
      Array.from({ length: BATCH_SESSION_DEFAULTS.maxRequests + 2 }, (_, i) =>
        offers.quote(i + 1),
      ),
    );
    const first = pool.execute(quotes[0]!, offers.input, t.signal);
    await Promise.race([ready.promise, first]);
    const expires = assert.rejects(
      pool.execute(
        await offers.quote(500, { expiresAt: f.a.now() + 1000 }),
        offers.input,
        t.signal,
      ),
      { code: PAID_EXECUTION_CODES.EXPIRED },
    );
    const pending = Promise.allSettled(
      quotes
        .slice(1, -2)
        .map((q) => pool.execute(q, offers.input, stop.signal)),
    );
    try {
      await assert.rejects(
        pool.execute(quotes.at(-1)!, offers.input, t.signal),
        { code: SESSION_CODES.BUSY },
      );
      await pool.execute(await other.quote(1), other.input, t.signal);
      assert.equal(other.generations(), 1);
      stop.abort();
      assert.ok(
        (await pending).every(
          (result) =>
            result.status === 'rejected' &&
            result.reason === stop.signal.reason,
        ),
      );
      f.a.time(f.a.now() + 1001);
    } finally {
      release.resolve();
      await first;
    }
    await expires;
    assert.equal(offers.generations(), 1);
    assert.deepEqual(f.a.calls, ['deposit']);
  },
);

void test(
  'C02 a signed width of 500 admits 499 cold waiters and rejects overflow without funding twice',
  { timeout: 30000 },
  async (t) => {
    const width = 500;
    const f = await multisellerLoopback(
      '1000000',
      '1000000',
      undefined,
      undefined,
      undefined,
      true,
      width,
    );
    const offers = f.offers[0]!;
    configureBlockEngine(offers);
    const pool = createBuyerSessionPool({
      ...f.options,
      meter: blockTestMeter,
      openingSupportsBlocks: true,
    });
    const release = batchDeferred<void>();
    const ready = batchDeferred<void>();
    const stop = new AbortController();
    const seller = f.a.seller();
    const open = seller.open.bind(seller);
    t.mock.method(seller, 'open', async (...args: Parameters<typeof open>) => {
      const result = await open(...args);
      ready.resolve();
      await release.promise;
      return result;
    });
    t.after(async () => {
      stop.abort();
      release.resolve();
      await pool.close();
      await f.close();
    });
    const quotes = await Promise.all(
      Array.from({ length: width + 1 }, (_, index) =>
        offers.quote(index + 1, { blockWindow: width }),
      ),
    );
    const first = pool.execute(quotes[0]!, offers.input, t.signal);
    const waiting = Promise.allSettled(
      quotes
        .slice(1, width)
        .map((q) => pool.execute(q, offers.input, stop.signal)),
    );
    try {
      await Promise.race([first, ready.promise]);
      await assert.rejects(
        pool.execute(quotes[width]!, offers.input, t.signal),
        { code: SESSION_CODES.BUSY },
      );
      stop.abort();
      const cancelled = (await waiting).filter(
        (row) => row.status === 'rejected' && row.reason === stop.signal.reason,
      );
      assert.equal(cancelled.length, width - 1);
      assert.equal(offers.generations(), 0);
    } finally {
      release.resolve();
      await first;
    }
    assert.equal(offers.generations(), 1);
    assert.deepEqual(f.a.calls, ['deposit']);
  },
);
