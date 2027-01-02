import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';

import { CONTROL_LIMITS, ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';
import { EngineError } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  DIAGNOSTIC_STEP_CODES,
  REQUEST_TIMING_PHASES,
} from '@gyblos/runtime/constants';

import { blockTestMeter } from '../support/batch-block-product';
import { batchOfferFixture } from '../support/batch-iroh-offer';
import { sessionRig } from '../support/batch-session';
import {
  failureCode,
  issueBurst,
  launchTimings,
  summarize,
} from './channel-benchmark-stats';
import { measureRoute, takeBuyerTiming } from './gateway-route-sample';

void test('C03 quote timestamps stay consistent across an advancing millisecond', async (t) => {
  const f = await sessionRig();
  t.after(async () => {
    await f.dispose();
    await rm(f.root, { recursive: true, force: true });
  });
  let time = f.now();
  const offers = await batchOfferFixture(f.terms, f.owner, () => ++time);
  const first = await offers.quote(1);
  const second = await offers.quote(2);
  for (const offer of [offers.base, first.offer, second.offer]) {
    assert.equal(
      offer.expiresAt - offer.issuedAt,
      CONTROL_LIMITS.quoteLifetimeMs,
    );
    assert.ok(offer.availability.observedAt <= offer.issuedAt);
  }
  assert.ok(second.offer.issuedAt > first.offer.issuedAt);
});

void test('C03 elapsed times use nearest rank and throughput uses one wall clock per burst', () => {
  const row = (first: number, end: number) => ({ first, end, tokens: 96 });
  const report = summarize(
    [
      [row(5, 100), row(25, 80)],
      [row(12, 40), row(7, 60)],
    ],
    2,
    96,
  );
  assert.deepEqual(report, {
    count: 4,
    ttftMs: [7, 25],
    totalMs: [60, 100],
    tokensPerSecond: 2400,
  });
});

void test('C03 unequal token counts, lost requests or invalid timing cannot produce a comparison', () => {
  const row = { first: 2, end: 20, tokens: 96 };
  for (const invalid of [
    [],
    [[row]],
    [[row, { ...row, tokens: 95 }]],
    [[row, { ...row, first: 21 }]],
    [[row, { ...row, first: Number.NaN }]],
    [[row, { ...row, end: Number.POSITIVE_INFINITY }]],
  ])
    assert.throws(() => summarize(invalid, 2, 96));
});

void test('C03 offered requests enter in order with bounded concurrency and a failure stops new dispatch', async () => {
  const started: number[] = [];
  let active = 0;
  let peak = 0;
  const result = await issueBurst(8, 2, async (i) => {
    started.push(i);
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    if (i === 2) throw new Error('synthetic');
    return i;
  });
  assert.equal(peak, 2);
  assert.deepEqual(started, [0, 1, 2, 3]);
  assert.equal(result.filter((v) => v.status === 'rejected').length, 1);
  assert.equal(result.length, 4);
});

void test('C03 launch timings count accepted and failed operations without retaining payloads or exceptions', async () => {
  let now = 100;
  const timing = launchTimings(() => now);
  now += 12;
  const first = timing.buyerHold(async () => {
    now += 3;
    return 'private-value';
  });
  assert.equal(await first, 'private-value');
  const error = new Error('private-error');
  await assert.rejects(
    timing.buyerHold(async () => {
      now += 5;
      throw error;
    }),
    (value) => value === error,
  );
  assert.deepEqual(timing.report().buyerHold, {
    started: 2,
    completed: 1,
    failed: 1,
    firstStartMs: 12,
    lastStartMs: 15,
    lastSuccessMs: 15,
    lastEndMs: 20,
  });
  assert.doesNotMatch(JSON.stringify(timing.report()), /private/);
});

void test('C03 direct failures preserve only engine codes and cannot masquerade as a channel failure', () => {
  const error = new EngineError(ENGINE_ERROR_CODES.TIMEOUT);
  assert.equal(failureCode(error, false), ENGINE_ERROR_CODES.TIMEOUT);
  assert.equal(failureCode(error, true), PAID_EXECUTION_CODES.INTERNAL);
  const secret = 'PRIVATE-CANARY';
  assert.equal(failureCode(new Error(secret), false), undefined);
  assert.equal(
    failureCode(Object.assign(error, { code: secret }), false),
    undefined,
  );
});

function streamReply(parts: string[]) {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts)
          controller.enqueue(new TextEncoder().encode(part));
        controller.close();
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

const output = 'data: {"choices":[{"delta":{"content":"ab"}}]}\n\n';
const usage =
  'data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\n';
const done = 'data: [DONE]\n\n';
void test('route timing starts at dispatch and counts only the first completed text frame', async () => {
  let tick = 0;
  const reply = streamReply([
    'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
    'data: {"choices":[{"delta":{"reasoning":"private"}}]}\n\n',
    output.slice(0, -4),
    output.slice(-4),
    usage + done,
  ]);
  const measured = await measureRoute(
    async () => reply,
    (text) => text.length,
    () => tick++,
  );
  assert.deepEqual(measured, {
    headersMs: 1,
    first: 5,
    end: 7,
    tokens: 2,
    firstChunkTokens: 2,
    inputTokens: 5,
  });
});

void test('route timing rejects incomplete, unsuccessful or inconsistent streams', async () => {
  for (const chunks of [
    [output, usage],
    [output, done],
    [usage, done],
    [output, usage, usage, done],
    [output, output, usage, done],
    [output, 'data: {"error":{"code":"failed"}}\n\n', usage, done],
  ]) {
    await assert.rejects(
      measureRoute(
        async () => streamReply(chunks),
        (text) => text.length,
      ),
    );
  }
});

void test('later deltas and a delayed terminal marker never replace the first visible text time', async () => {
  const reads = [10, 14, 22, 33, 41, 99, 110];
  const sample = await measureRoute(
    async () =>
      streamReply([
        output.replace('ab', 'a'),
        output.replace('ab', 'b'),
        usage,
        done,
      ]),
    (text) => text.length,
    () => reads.shift() ?? Number.NaN,
  );
  assert.deepEqual([sample.headersMs, sample.first, sample.end], [4, 12, 100]);
  assert.equal(sample.firstChunkTokens, 1);
  assert.equal(sample.tokens, 2);
});

void test('route timing requires one buyer record with one opening and a measured first text inside the request', () => {
  const open = {
    phase: REQUEST_TIMING_PHASES.CHANNEL_OPEN,
    code: DIAGNOSTIC_STEP_CODES.OK,
    durationMs: 3,
  };
  const timing = { firstTextMs: 4, totalMs: 15, steps: [open] };
  const queue = [timing];
  assert.equal(takeBuyerTiming(queue), timing);
  assert.equal(queue.length, 0);
  for (const wrong of [
    [],
    [timing, timing],
    [{ ...timing, steps: [] }],
    [{ ...timing, steps: [open, open] }],
    [{ ...timing, firstTextMs: undefined }],
    [{ ...timing, firstTextMs: Number.NaN }],
    [{ ...timing, firstTextMs: 16 }],
    [{ ...timing, firstTextMs: 2 }],
  ]) {
    assert.throws(() => takeBuyerTiming(wrong));
  }
});

void test('a window timing requires a certified prefix and distinguishes its separating space from metered output', async () => {
  const prefix = '12345678 ';
  const tail = 'abc';
  const frame = (content: string) => output.replace('ab', content);
  const finish = usage.replace('tokens":2', 'tokens":12') + done;
  const sample = (chunks: string[]) =>
    measureRoute(
      () => streamReply([...chunks.map(frame), finish]),
      blockTestMeter.count,
      undefined,
      blockTestMeter,
    );
  await assert.rejects(sample([prefix + tail]));
  await assert.rejects(sample([prefix.trimEnd(), ' ' + tail]));
  const early = await sample([prefix, tail]);
  assert.equal(early.prefixTokens, 8);
  assert.equal(early.firstChunkTokens, 9);
  assert.equal(early.tokens, 12);
});
