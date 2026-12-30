import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { waitingPorts } from '@gyblos/buyer/paid-stop';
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
import { within } from './support/test-deadline';

async function fullWindow(t: TestContext, application = false) {
  const blockWindow = 2;
  const f = await multisellerLoopback(
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    true,
    blockWindow,
  );
  const release = batchDeferred<void>();
  let close = async () => {};
  t.after(async () => {
    release.resolve();
    try {
      await close();
    } finally {
      await f.close();
    }
  });
  const offers = f.offers[0]!;
  const other = f.offers[1]!;
  configureBlockEngine(offers);
  configureBlockEngine(other);
  const pool = createBuyerSessionPool({
    ...f.options,
    meter: blockTestMeter,
    openingSupportsBlocks: true,
    ...(application && waitingPorts({ selections: new Map() })),
  });
  close = pool.close;
  const quote = (id: number, expiresAt?: number) =>
    offers.quote(id, { blockWindow, ...(expiresAt && { expiresAt }) });
  const ask = (q: Awaited<ReturnType<typeof quote>>, signal = t.signal) =>
    pool.execute(q, offers.input, signal);
  await ask(await quote(1));
  const full = batchDeferred<void>();
  const { generate } = offers.live.engine;
  let entered = 0;
  offers.live.engine.generate = async (input) => {
    if (++entered === blockWindow) full.resolve();
    await release.promise;
    return generate(input);
  };
  const quotes = await Promise.all([quote(2), quote(3)]);
  const running = Promise.all(quotes.map((q) => ask(q)));
  await Promise.race([full.promise, running]);
  assert.equal(entered, blockWindow);
  return {
    f,
    offers,
    quote,
    ask,
    async otherSeller() {
      await pool.execute(
        await other.quote(1, { blockWindow }),
        other.input,
        t.signal,
      );
      assert.equal(other.generations(), 1);
    },
    async finish() {
      release.resolve();
      await running;
    },
  };
}

void test(
  'a full pool without waiting enabled still refuses immediately',
  { timeout: 30000 },
  async (t) => {
    const { ask, quote, finish } = await fullWindow(t);
    try {
      await assert.rejects(ask(await quote(4)), { code: SESSION_CODES.BUSY });
    } finally {
      await finish();
    }
  },
);

void test(
  'a full warm channel drops cancelled and expired waiters before dispatch and reuses its deposit',
  { timeout: 30000 },
  async (t) => {
    const { f, ask, quote, offers, finish } = await fullWindow(t, true);
    const stop = new AbortController();
    const expired = await quote(5, f.a.now() + 250);
    const ready = await quote(6);
    const mismatch = await offers.quote(7, { blockWindow: 4 });
    const cancelled = ask(await quote(4), stop.signal);
    const expiring = ask(expired);
    const queued = Promise.allSettled([cancelled, expiring, ask(ready)]);
    try {
      stop.abort();
      f.a.time(expired.offer.expiresAt);
      await assert.rejects(ask(ready), { code: SESSION_CODES.BUSY });
      await assert.rejects(within(ask(mismatch)), { code: SESSION_CODES.BUSY });
      await assert.rejects(within(expiring), {
        code: PAID_EXECUTION_CODES.EXPIRED,
      });
      assert.equal(f.a.seller().snapshot().reservedAtomic, '400');
    } finally {
      await finish();
    }
    const [stopped, , answered] = await queued;
    assert.equal(stopped.status, 'rejected');
    assert.equal(stopped.reason, stop.signal.reason);
    assert.equal(answered.status, 'fulfilled');
    assert.equal(answered.value.approval.approvedAtomic, '80');
    assert.equal(offers.generations(), 4);
    assert.equal(f.a.seller().snapshot().reservedAtomic, '0');
    assert.equal(f.a.seller().snapshot().cumulativeAtomic, '320');
    assert.deepEqual(f.a.calls, ['deposit']);
  },
);

void test(
  'a full warm backlog refuses overflow while another seller can answer',
  { timeout: 30000 },
  async (t) => {
    const { ask, quote, otherSeller, finish } = await fullWindow(t, true);
    const stop = new AbortController();
    const quotes = await Promise.all(
      Array.from({ length: BATCH_SESSION_DEFAULTS.maxRequests + 1 }, (_, i) =>
        quote(i + 4),
      ),
    );
    const one = new AbortController();
    const first = ask(quotes[0]!, one.signal);
    const pending = Promise.allSettled(
      quotes.slice(1, -1).map((q) => ask(q, stop.signal)),
    );
    try {
      await assert.rejects(ask(quotes.at(-1)!), { code: SESSION_CODES.BUSY });
      await otherSeller();
      one.abort();
      await assert.rejects(
        first,
        (reason: unknown) => reason === one.signal.reason,
      );
      const replacement = ask(quotes.at(-1)!, stop.signal);
      stop.abort();
      await assert.rejects(
        replacement,
        (reason: unknown) => reason === stop.signal.reason,
      );
    } finally {
      one.abort();
      stop.abort();
      await finish();
    }
    assert.ok(
      (await pending).every(
        (r) => r.status === 'rejected' && r.reason === stop.signal.reason,
      ),
    );
  },
);
