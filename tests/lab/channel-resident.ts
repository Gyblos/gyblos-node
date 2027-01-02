import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { blockTestMeter } from '../support/batch-block-product';
import { batchDeferred } from '../support/batch-deferred';
import { failureCode } from './channel-benchmark-stats';
import { residentServer } from './channel-resident-engine';
import { residentPool } from './channel-resident-pool';
import { residentProof } from './channel-resident-proof';

const meter = {
  ...blockTestMeter,
  count: (text: string) => text.match(/[^ ]+/g)?.length ?? 0,
  stablePrefix(text: string, target = Number.MAX_SAFE_INTEGER) {
    let characters = 0;
    let tokens = 0;
    for (const part of text.matchAll(/[^ ]+ /g)) {
      characters = part.index + part[0].length - 1;
      if (++tokens >= target) break;
    }
    return { characters, tokens };
  },
};
const width = Number(process.env.GYBLOS_TEST_WIDTH ?? 32);
const deposit = '1000000';
const capabilities = { blockWindow: width, maxTokens: 64, maxAtomic: '600' };
const scenario = async (t: TestContext, lag: number) => {
  await using cleanup = new AsyncDisposableStack();
  const engines = await residentServer(t, width);
  const f = await residentPool(t, cleanup, width, lag, meter);
  const { session, offers, pool, backend, writes } = f;
  const proof = residentProof();
  const amounts = new Map<string, number>();
  let channel: string | undefined;
  let remaining = new Map<string, number>();
  let shortest = Infinity;
  const reserve = session.reserveBlocks.bind(session);
  t.mock.method(
    session,
    'reserveBlocks',
    (...args: Parameters<typeof reserve>) => {
      const id = args[0].requestId;
      const expires = remaining.get(id);
      assert.ok(expires);
      shortest = Math.min(shortest, expires - Date.now());
      remaining.delete(id);
      return reserve(...args);
    },
  );
  const input = { ...offers.input, maxTokens: 64 };
  let billed = 0;
  let entered = 0;
  let active = 0;
  let start = batchDeferred<void>();
  let ready = batchDeferred<void>();
  let peakHeap = 0;
  let peakDepth = 0;
  let signed = 0;
  let generated = 0;
  const accept = session.acceptBlock.bind(session);
  t.mock.method(
    session,
    'acceptBlock',
    async (...args: Parameters<typeof accept>) => {
      const result = await accept(...args);
      if (args[0].terminal) {
        proof.accept(
          args[0].bill.requestId,
          Number(args[0].bill.chargedAtomic),
        );
        signed++;
      }
      return result;
    },
  );
  offers.generate(async (request) => {
    const index = entered++;
    if (entered === width) ready.resolve();
    await start.promise;
    assert.equal(entered, width);
    request.signal?.throwIfAborted();
    active++;
    try {
      const answer = await engines.at(index).generate({
        prompt:
          'Give the first 90 digits of pi without spaces. Example ' +
          index +
          '.',
        maxTokens: 32,
        signal: request.signal,
        onText: request.onText,
      });
      const tokens = meter.count(answer.text);
      assert.ok(tokens > 0);
      billed += (tokens + 2) * 8;
      generated++;
      peakDepth = Math.max(peakDepth, generated - signed);
      return {
        ...answer,
        usage: { ...answer.usage, inputTokens: 2, outputTokens: tokens },
      };
    } finally {
      active--;
    }
  });
  cleanup.defer(() => start.resolve());
  async function run(round: number) {
    engines.reset();
    peakDepth = 0;
    peakHeap = 0;
    entered = 0;
    start = batchDeferred<void>();
    ready = batchDeferred<void>();
    const before = { ...writes };
    shortest = Infinity;
    f.refresh();
    const issueStart = performance.now();
    const quotes = await Promise.all(
      Array.from({ length: width }, (_, i) =>
        offers.quote(round * (width + 1) + i + 1, capabilities),
      ),
    );
    remaining = new Map(
      quotes.map(({ offer }) => [offer.requestId, offer.expiresAt]),
    );
    assert.equal(remaining.size, width);
    const origin = performance.now();
    const latency: number[] = [];
    const jobs = quotes.map(async (q) => {
      const reply = await pool.execute(q, input, t.signal);
      latency.push(performance.now() - origin);
      const amount = Number(reply.approval.approvedAtomic);
      assert.equal(amount, (meter.count(reply.value.text) + 2) * 8);
      amounts.set(q.offer.requestId, amount);
      return amount;
    });
    const settled = Promise.allSettled(jobs);
    const admitted = await Promise.race([
      ready.promise.then(() => true),
      Promise.all(jobs).then(
        () => false,
        () => false,
      ),
      delay(115000, false, { ref: false }),
    ]);
    t.diagnostic(
      JSON.stringify({
        round,
        backend,
        lag,
        issueMs: Math.round(origin - issueStart),
        shortest,
        width,
        entered,
        admission: Math.round(performance.now() - origin),
      }),
    );
    if (!admitted) {
      start.resolve();
      const results = await settled;
      const failures = results.flatMap((item) =>
        item.status === 'rejected'
          ? [failureCode(item.reason, true) ?? 'unknown']
          : [],
      );
      t.diagnostic(
        JSON.stringify({
          failures: failures.length,
          codes: [...new Set(failures)],
        }),
      );
      assert.fail(
        'Only ' + entered + ' of ' + width + ' calls reached the model barrier',
      );
    }
    assert.equal(remaining.size, 0);
    assert.ok(shortest > 0);
    const id = session.snapshot().channelId;
    assert.ok(id);
    channel ??= id;
    assert.ok(channel === id);
    await f.checkDeposit();
    assert.equal(session.snapshot().reservedAtomic, String(width * 600));
    const extra = await offers.quote((round + 1) * (width + 1), capabilities);
    await assert.rejects(pool.execute(extra, input, t.signal), {
      code: SESSION_CODES.BUSY,
    });
    start.resolve();
    await delay(1);
    while (active) {
      await engines.sample();
      peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
      await delay(25);
    }
    const results = await settled;
    const buyerWrites = writes.buyer - before.buyer;
    const sellerWrites = writes.seller - before.seller;
    peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
    const total = results.reduce(
      (sum, r) => (r.status === 'fulfilled' ? sum + r.value : sum),
      0,
    );
    latency.sort((a, b) => a - b);
    const percentile = (ratio: number) =>
      Math.round(latency[Math.ceil(latency.length * ratio) - 1] ?? Number.NaN);
    const finished = performance.now() - origin;
    t.diagnostic(
      JSON.stringify({
        round,
        backend,
        lag,
        buyerWrites,
        sellerWrites,
        width,
        peak: engines.peak(),
        completed: latency.length,
        peakDepth,
        peakHeap,
        p50: percentile(0.5),
        p95: percentile(0.95),
        p99: percentile(0.99),
        ms: Math.round(finished),
        perSecond: (latency.length * 1000) / finished,
        signed,
        billed,
      }),
    );
    assert.equal(latency.length, width);
    assert.equal(engines.peak(), width);
    assert.equal(signed, (round + 1) * width);
    assert.equal(generated, signed);
    assert.equal(session.snapshot().reservedAtomic, '0');
    assert.equal(session.snapshot().cumulativeAtomic, String(billed));
    assert.ok(buyerWrites >= width * 3 && sellerWrites >= width * 2);
    assert.equal(amounts.size, signed);
    proof.check(amounts);
    const entries = await f.inspect();
    assert.equal(entries.length, 1);
    const entry = entries[0]!;
    assert.equal(entry.requestId, null);
    assert.equal(entry.uncertain, false);
    assert.ok(entry.stored?.snapshot.channelId === channel);
    assert.equal(entry.stored.snapshot.reservedAtomic, '0');
    assert.equal(entry.stored.snapshot.cumulativeAtomic, String(billed));
    await f.checkDeposit();
    return total;
  }
  const cold = await run(0);
  assert.equal(cold, billed);
  const warm = await run(1);
  assert.equal(cold + warm, billed);
  const closed = await session.close();
  assert.equal(closed.chargedAtomic, String(billed));
  assert.equal(closed.refundedAtomic, String(Number(deposit) - billed));
  t.diagnostic(
    JSON.stringify({
      backend,
      width,
      lag,
      signed,
      billed,
      refund: Number(closed.refundedAtomic),
    }),
  );
};
for (const lag of [0, 5])
  void test(
    'C03 signed channel drives cold and warm llama.cpp slots with exact balances, storage delay ' +
      String(lag) +
      ' ms',
    { timeout: 590000 },
    (t) => scenario(t, lag),
  );
