import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { DeclinedExpiredQuote } from '@gyblos/node/batch-buyer';

import { blockProduct } from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';

const limit = BATCH_SESSION_DEFAULTS.maxPendingOperations;

async function earlierRequest(
  f: Awaited<ReturnType<typeof blockProduct>>,
  cleanup: AsyncDisposableStack,
  id: number,
  signal: AbortSignal,
) {
  const blocked = batchDeferred<void>();
  const unblock = batchDeferred<void>();
  cleanup.defer(() => unblock.resolve());
  const engine = f.offers.live.engine;
  const original = engine.generate;
  engine.generate = async (input) => {
    blocked.resolve();
    await unblock.promise;
    return original.call(engine, input);
  };
  const quote = await f.offers.quote(id);
  const result = Promise.allSettled([
    f.buyer.execute(quote, f.offers.input, signal),
  ]);
  await Promise.race([blocked.promise, result]);
  engine.generate = original;
  return { requestId: quote.offer.requestId, result, unblock };
}

async function stalled(
  t: TestContext,
  count: number,
  advanceMs?: number,
  short = false,
) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const f = await blockProduct({
    maxInFlight: count + (advanceMs === undefined ? 1 : 2),
    depositAtomic: '10000',
  });
  cleanup.defer(() => rm(f.f.root, { recursive: true, force: true }));
  cleanup.defer(f.close);
  const { offers, buyer } = f;
  await buyer.execute(await offers.quote(1), offers.input, t.signal);
  const seller = f.f.seller();
  const slow =
    advanceMs === undefined
      ? undefined
      : await earlierRequest(f, cleanup, count + 3, t.signal);
  if (advanceMs) f.f.time(f.f.now() + advanceMs);
  const generate = offers.live.engine.generate.bind(offers.live.engine);
  const reserve = seller.reserveBlocks.bind(seller);
  const start = batchDeferred<void>();
  const ready = batchDeferred<void>();
  const paused = batchDeferred<void>();
  const resume = batchDeferred<void>();
  cleanup.defer(() => resume.resolve());
  cleanup.defer(() => start.resolve());
  let entered = 0;
  offers.live.engine.generate = async (input) => {
    if (++entered === count) ready.resolve();
    await start.promise;
    if (short) {
      const result = await generate({ ...input, onText: undefined });
      const text = 'aa';
      await input.onText?.(text);
      return {
        ...result,
        text,
        usage: { ...result.usage, outputTokens: text.length },
      };
    }
    return generate(input);
  };
  const checkpoint = seller.checkpoint.bind(seller);
  let seen = 0;
  const order: string[] = [];
  seller.checkpoint = async (intent) => {
    if (intent.index === 0) order.push(intent.bill.requestId);
    if (++seen === 1) {
      paused.resolve();
      await resume.promise;
    }
    return checkpoint(intent);
  };
  const quotes = await Promise.all(
    Array.from({ length: count }, (_, i) => offers.quote(i + 2)),
  );
  const initial = Promise.allSettled(
    quotes.map((q) => buyer.execute(q, offers.input, t.signal)),
  );
  await Promise.race([ready.promise, initial]);
  assert.equal(entered, count);
  start.resolve();
  await Promise.race([paused.promise, initial]);
  await nextTurn();
  assert.equal(seen, 1);
  const verified = batchDeferred<void>();
  const hold = offers.live.reserve;
  offers.live.reserve = () => {
    const slot = hold();
    if (!slot) return;
    return {
      ...slot,
      readiness: () => {
        const ready = slot.readiness();
        verified.resolve();
        return ready;
      },
    };
  };
  let before: number | undefined;
  seller.reserveBlocks = (...args) => {
    before = seen;
    return reserve(...args);
  };
  const quote = await offers.quote(count + 2);
  const last = Promise.allSettled([
    buyer.execute(quote, offers.input, t.signal),
  ]);
  await Promise.race([verified.promise, last]);
  await nextTurn();
  assert.equal(before, undefined);
  slow?.unblock.resolve();
  await nextTurn();
  return {
    f,
    quote,
    oldestPosition: () => slow && order.indexOf(slow.requestId),
    before: () => before,
    async finish() {
      resume.resolve();
      const [siblings, [result], extra] = await Promise.all([
        initial,
        last,
        slow?.result,
      ]);
      if (extra) assert.equal(extra[0].status, 'fulfilled');
      assert.ok(siblings.every((r) => r.status === 'fulfilled'));
      return result!;
    },
  };
}

void test(
  'H62 an earlier request deadline wins the next vacant checkpoint slot after the sealed turn',
  { timeout: 30000 },
  async (t) => {
    const probe = await stalled(t, limit + 1, 1000);
    const result = await probe.finish();
    assert.equal(result.status, 'fulfilled');
    assert.equal(probe.before(), limit);
    assert.equal(probe.oldestPosition(), limit);
    assert.equal(
      (await probe.f.buyer.close()).chargedAtomic,
      String((limit + 4) * 80),
    );
  },
);

void test(
  'H62 a queued reservation follows the admitted checkpoints and equal deadlines keep arrival order',
  { timeout: 30000 },
  async (t) => {
    const probe = await stalled(t, limit + 1, 0);
    const result = await probe.finish();
    assert.equal(result.status, 'fulfilled');
    assert.equal(probe.before(), limit);
    assert.equal(
      (await probe.f.buyer.close()).chargedAtomic,
      String((limit + 4) * 80),
    );
    assert.equal(probe.oldestPosition(), limit + 1);
  },
);

void test(
  'H62 a live generation waiting on a prefix gets a slot ahead of a tied terminal backlog',
  { timeout: 30000 },
  async (t) => {
    const probe = await stalled(t, limit + 1, 0, true);
    const result = await probe.finish();
    assert.equal(result.status, 'fulfilled');
    assert.equal(probe.before(), limit);
    assert.equal(probe.oldestPosition(), limit);
    assert.equal(
      (await probe.f.buyer.close()).chargedAtomic,
      String(160 + (limit + 2) * 32),
    );
  },
);

void test(
  'H62 a quote expiring behind the active checkpoint gets no seller hold or inference',
  { timeout: 15000 },
  async (t) => {
    const probe = await stalled(t, 1);
    const { f } = probe;
    f.f.time(probe.quote.offer.expiresAt);
    const result = await probe.finish();
    assert.equal(result.status, 'rejected');
    assert.ok(result.reason instanceof DeclinedExpiredQuote);
    assert.equal(probe.before(), undefined);
    assert.equal(f.offers.generations(), 2);
    for (const side of [f.f.buyer, f.f.seller()]) {
      assert.equal(side.snapshot().reservedAtomic, '0');
      assert.equal(side.snapshot().cumulativeAtomic, '160');
    }
    assert.equal((await f.buyer.close()).chargedAtomic, '160');
  },
);
