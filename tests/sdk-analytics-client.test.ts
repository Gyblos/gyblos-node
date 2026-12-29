import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EVENT, parseBatch, VERSION } from '@gyblos/sdk-analytics/browser';
import {
  createClientMeter,
  createLocalMeter,
  type ClientReading,
  type ClientSummary,
} from '@gyblos/sdk-analytics/client';

void test('client timing only starts after consent and records first delivered text once including zero and cancellation', () => {
  let time = 30.25;
  let allowed = false;
  const readings: ClientReading[] = [];
  const meter = createClientMeter({
    consent: () => allowed,
    now: () => time,
    record: (r) => readings.push(r),
  });
  const ignored = meter.start();
  allowed = true;
  ignored.text();
  ignored.complete();
  const first = meter.start();
  first.text();
  time += 10;
  first.text();
  first.complete();
  first.fail();
  const next = meter.start();
  time += 7.5;
  next.text();
  time += 5;
  next.fail();
  const stopped = meter.start();
  time += 12;
  stopped.cancel();
  meter.start().complete();
  meter.start().fail();
  const json = meter.start(false);
  json.text();
  time += 3;
  json.complete();
  assert.deepEqual(readings, [
    { streamed: true, firstTextMs: 0, durationMs: 10, outcome: 'complete' },
    { streamed: true, firstTextMs: 8, durationMs: 13, outcome: 'interrupted' },
    { streamed: true, firstTextMs: null, durationMs: 12, outcome: 'cancelled' },
    { streamed: true, firstTextMs: null, durationMs: 0, outcome: 'empty' },
    { streamed: true, firstTextMs: null, durationMs: 0, outcome: 'failed' },
    { streamed: false, firstTextMs: null, durationMs: 3, outcome: 'complete' },
  ]);
  const inflight = meter.start();
  inflight.text();
  meter.withdraw();
  inflight.complete();
  const prior = meter.start();
  allowed = false;
  prior.complete();
  assert.equal(readings.length, 6);
});
void test('client timing rejects backwards or invalid clocks, isolates observers and can be disabled without timers', async () => {
  let time = 1000;
  let reports = 0;
  const meter = createClientMeter({
    consent: () => true,
    now: () => time,
    record: () => {
      reports++;
      throw Error('fault-canary');
    },
  });
  for (const invalid of [
    999,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    86_400_000,
  ]) {
    time = 1000;
    const reading = meter.start();
    time = invalid;
    reading.text();
    time = 1200;
    reading.complete();
  }
  assert.equal(reports, 0);
  const backwards = meter.start();
  time = 1300;
  backwards.text();
  time = 1220;
  backwards.complete();
  assert.equal(reports, 0);
  const valid = meter.start();
  valid.text();
  valid.complete();
  assert.equal(reports, 1);
  const inert = createClientMeter();
  inert.start().fail();
  createClientMeter({
    consent: () => {
      throw Error();
    },
    now: () => 0,
    record: () => {
      reports++;
    },
  })
    .start()
    .complete();
  createClientMeter({
    consent: () => true,
    now: () => {
      throw Error();
    },
    record: () => {
      reports++;
    },
  })
    .start()
    .cancel();
  assert.equal(reports, 1);
  createClientMeter({
    consent: () => true,
    now: () => 0,
    record: async () => {
      throw Error();
    },
  })
    .start()
    .cancel();
  await Promise.resolve();
});
void test('client reports are bounded, contain only aggregate measurements and coalesce slow storage without losing the latest state', async () => {
  let release: () => void = () => assert.fail();
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let now = 0;
  const reports: ClientSummary[] = [];
  const meter = createLocalMeter({
    enabled: () => true,
    now: () => now,
    save: async (value) => {
      reports.push(value);
      await pending;
    },
  });
  for (let n = 1; n <= 300; n++) {
    const span = meter.start();
    now += n;
    span.text();
    now += 1;
    span.complete();
    if (n === 1) await Promise.resolve();
  }
  await Promise.resolve();
  assert.equal(reports.length, 1);
  const last = meter.snapshot();
  assert.equal(last.samples, 256);
  assert.equal(last.completed, 256);
  assert.equal(last.measured, 256);
  assert.deepEqual(last.firstTextMs, {
    p50: 172,
    p90: 275,
    p95: 288,
    p99: 298,
  });
  release();
  await meter.flush();
  assert.equal(reports.length, 2);
  assert.deepEqual(reports[1], last);
  assert.doesNotMatch(
    JSON.stringify(last),
    /owner|provider|model|key|ticket|prompt|answer|error|content|[0-9a-f]{8}-/i,
  );
  meter.withdraw();
  assert.equal(meter.snapshot().samples, 0);
});
void test('only complete streams contribute client percentiles and write failures never become request failures', async () => {
  let allowed = true;
  let now = 0;
  let writes = 0;
  const meter = createLocalMeter({
    enabled: () => allowed,
    now: () => now,
    save: async () => {
      writes++;
      throw Error('write-canary');
    },
  });
  const failed = meter.start();
  failed.text();
  now++;
  failed.fail();
  const stopped = meter.start();
  stopped.text();
  now++;
  stopped.cancel();
  meter.start().complete();
  const whole = meter.start(false);
  whole.text();
  whole.complete();
  await meter.flush();
  assert.equal(writes, 1);
  assert.equal(meter.snapshot().firstTextMs, null);
  const ok = meter.start();
  now += 2;
  ok.text();
  ok.complete();
  await meter.flush();
  const data = meter.snapshot();
  assert.deepEqual(data.firstTextMs, { p50: 2, p90: 2, p95: 2, p99: 2 });
  assert.equal(data.samples, 5);
  assert.equal(data.streamed, 4);
  assert.equal(data.measured, 1);
  assert.equal(data.interrupted, 1);
  assert.equal(data.cancelled, 1);
  assert.equal(data.empty, 1);
  assert.equal(writes, 2);
  allowed = false;
  meter.start().complete();
  await meter.flush();
  assert.equal(writes, 2);
});
void test('browser timing contract rejects impossible values, extra dimensions and content before delivery', () => {
  const sample = {
    streamed: true,
    outcome: 'complete',
    firstTextMs: 7,
    durationMs: 25,
  };
  const parse = (properties: object) =>
    parseBatch(
      JSON.stringify([
        {
          name: EVENT.RESPONSE,
          id: crypto.randomUUID(),
          time: 1,
          version: VERSION,
          properties,
        },
      ]),
      1,
    );
  assert.ok(parse(sample));
  assert.ok(parse({ ...sample, firstTextMs: 0 }));
  for (const change of [
    { firstTextMs: 26 },
    { firstTextMs: -1 },
    { firstTextMs: 1.5 },
    { durationMs: 86_400_000 },
    { outcome: 'other' },
    { firstTextMs: null },
    { streamed: false },
    { outcome: 'empty' },
    { outcome: 'failed' },
    { content: 'canary' },
    { id: 'visitor' },
    { model: 'private' },
  ]) {
    assert.equal(parse({ ...sample, ...change }), null);
  }
  assert.ok(parse({ ...sample, streamed: false, firstTextMs: null }));
});
