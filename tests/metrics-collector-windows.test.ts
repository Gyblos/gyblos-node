import assert from 'node:assert/strict';
import test from 'node:test';

import { runAggregation } from '@gyblos/metrics-collector/aggregate';
import { AGGREGATES } from '@gyblos/metrics-collector/constants';
import type { NetworkStats } from '@gyblos/metrics-collector/stats';
import type { NetworkWindowStats } from '@gyblos/metrics-collector/stats-window';

import { DEVNET_CHAIN } from './support/metrics-collector';
import {
  DAY,
  DAY_START,
  HOUR,
  insertReceipt,
} from './support/metrics-collector-aggregates';
import { createCollectorD1 } from './support/metrics-collector-d1';
import {
  MINUTE,
  windowCollector,
  windowQuery,
} from './support/metrics-collector-windows';

const network = (query: string) => `/v1/stats/network?${query}`;
const NOW = DAY_START + 30 * HOUR + 20 * MINUTE;
const NEXT_HOUR = DAY_START + 31 * HOUR;
const headline = (body: NetworkWindowStats) =>
  body.buckets.map((bucket) => bucket.free?.requests.headline ?? 0);
const DAY_ONLY = [
  'conflicts',
  'activeSellers',
  'modelsServed',
  'buyers',
  'withheld',
] as const;
const totalsOnly = (side: object | null) =>
  side &&
  Object.fromEntries(
    Object.entries(side).filter(
      ([key]) => !(DAY_ONLY as readonly string[]).includes(key),
    ),
  );

void test('a network window sums the hourly receipt totals per side into the requested buckets, including the hour in progress', async () => {
  const database = createCollectorD1();
  for (const at of [5, 22, 25, 29].map((hours) => DAY_START + hours * HOUR))
    insertReceipt(database, { receivedAt: at });
  insertReceipt(database, { receivedAt: NOW - 10 * MINUTE, paid: true });
  await runAggregation(database, NOW, DEVNET_CHAIN);
  const get = windowCollector(database, NOW);
  const start = NEXT_HOUR - 24 * HOUR;
  const santiagoMidnight = DAY_START + 27 * HOUR;

  const answer = await get<NetworkWindowStats>(
    network(windowQuery(start, NEXT_HOUR, [santiagoMidnight])),
  );

  assert.equal(answer.status, 200);
  assert.equal(answer.cache, 'public, max-age=300');
  assert.deepEqual(
    [
      answer.body.start,
      answer.body.end,
      answer.body.formulaVersion,
      answer.body.aggregatedAt,
    ],
    [start, NEXT_HOUR, AGGREGATES.formulaVersion, NOW],
  );
  assert.deepEqual(
    answer.body.buckets.map((bucket) => [
      bucket.start,
      bucket.end,
      bucket.coverage,
    ]),
    [
      [start, santiagoMidnight, 'final'],
      [santiagoMidnight, NEXT_HOUR, 'partial'],
    ],
  );
  assert.deepEqual(headline(answer.body), [2, 1]);
  assert.equal(answer.body.buckets[1]!.paid!.requests.headline, 1);
});

void test('a network window publishes only receipt totals: no buyers, sellers, models served, conflicts, observations, demand or breakdowns', async () => {
  const database = createCollectorD1();
  insertReceipt(database, { receivedAt: DAY_START + HOUR });
  await runAggregation(database, NOW, DEVNET_CHAIN);
  const get = windowCollector(database, NOW);

  const answer = await get<Record<string, unknown>>(
    network(windowQuery(DAY_START, DAY_START + 24 * HOUR)),
  );

  assert.deepEqual(Object.keys(answer.body).sort(), [
    'aggregatedAt',
    'buckets',
    'end',
    'formulaVersion',
    'historyStart',
    'start',
  ]);
  const [bucket] = answer.body.buckets as Record<string, unknown>[];
  assert.deepEqual(Object.keys(bucket!).sort(), [
    'coverage',
    'end',
    'free',
    'paid',
    'start',
  ]);
  const free = bucket!.free as Record<string, unknown>;
  for (const key of DAY_ONLY) assert.equal(Object.hasOwn(free, key), false);
  assert.deepEqual(Object.keys(free).sort(), [
    'backedByPayment',
    'outcomes',
    'requests',
    'sellerLatency',
    'successRate',
    'tokens',
  ]);
});

void test('each bucket says whether it is unknown, final, pending or partial from the aggregation state of the days it overlaps', async () => {
  const database = createCollectorD1();
  insertReceipt(database, { receivedAt: DAY_START + HOUR });
  await runAggregation(database, DAY_START + 26 * HOUR, DEVNET_CHAIN);
  const get = windowCollector(database, NOW);
  const query = network(
    windowQuery(DAY_START - 24 * HOUR, NEXT_HOUR, [
      DAY_START,
      DAY_START + 25 * HOUR,
      DAY_START + 29 * HOUR,
    ]),
  );

  const states = async () =>
    (await get<NetworkWindowStats>(query)).body.buckets.map(
      (bucket) => bucket.coverage,
    );

  assert.deepEqual(await states(), ['unknown', 'final', 'pending', 'partial']);
  database.raw
    .prepare('INSERT INTO collector_agg_dirty_days (day) VALUES (?)')
    .run(DAY);
  assert.deepEqual(await states(), [
    'unknown',
    'pending',
    'pending',
    'partial',
  ]);

  const empty = await windowCollector(
    createCollectorD1(),
    NOW,
  )<NetworkWindowStats>(network(windowQuery(DAY_START, NEXT_HOUR)));
  assert.deepEqual(
    empty.body.buckets.map((bucket) => bucket.coverage),
    ['unknown'],
  );
  assert.equal(empty.body.formulaVersion, null);
  assert.equal(empty.body.aggregatedAt, null);
  assert.equal(empty.body.historyStart, null);
});

void test('an in-progress bucket is pending while a past day it spans is dirty or was counted before that day ended', async () => {
  const database = createCollectorD1();
  insertReceipt(database, { receivedAt: DAY_START + HOUR });
  await runAggregation(database, DAY_START + 20 * HOUR, DEVNET_CHAIN);
  const get = windowCollector(database, NOW);
  const state = async (start: number) =>
    (await get<NetworkWindowStats>(network(windowQuery(start, NEXT_HOUR)))).body
      .buckets[0]!.coverage;

  assert.equal(await state(DAY_START + 12 * HOUR), 'pending');

  await runAggregation(database, NOW, DEVNET_CHAIN);
  assert.equal(await state(DAY_START + 12 * HOUR), 'partial');
  assert.equal(await state(DAY_START + 27 * HOUR), 'partial');
  database.raw
    .prepare('INSERT INTO collector_agg_dirty_days (day) VALUES (?)')
    .run(new Date(DAY_START + 24 * HOUR).toISOString().slice(0, 10));
  assert.equal(await state(DAY_START + 27 * HOUR), 'pending');
});

void test('a window from the epoch with range=all reads and covers only from the first captured day', async () => {
  const database = createCollectorD1();
  insertReceipt(database, { receivedAt: DAY_START + HOUR });
  await runAggregation(database, NOW, DEVNET_CHAIN);
  const get = windowCollector(database, NOW);

  const answer = await get<NetworkWindowStats>(
    network(windowQuery(0, NEXT_HOUR, [], true)),
  );

  assert.equal(answer.status, 200);
  assert.deepEqual(
    answer.body.buckets.map((bucket) => [
      bucket.start,
      bucket.coverage,
      bucket.free?.requests.headline,
    ]),
    [[0, 'partial', 1]],
  );
});

void test('a UTC-day-aligned window answers the same per-side totals as the daily aggregates', async () => {
  const database = createCollectorD1();
  const nextDay = DAY_START + 24 * HOUR;
  for (let index = 0; index < 6; index++) {
    insertReceipt(database, {
      receivedAt: DAY_START + index * HOUR,
      firstTokenMs: 120 * (index + 1),
      outcome: index === 2 ? 'failed' : 'completed',
    });
    insertReceipt(database, {
      paid: true,
      payer: `Wallet${index}`,
      amountAtomic: String(10 + index),
      feeAtomic: '1',
      receivedAt: nextDay + index * HOUR,
    });
  }
  insertReceipt(database, {
    status: 'seller-only',
    outcome: 'cancelled',
    receivedAt: nextDay + 9 * HOUR,
  });
  const now = DAY_START + 50 * HOUR;
  await runAggregation(database, now, DEVNET_CHAIN);
  const get = windowCollector(database, now);
  const nextDayText = new Date(nextDay).toISOString().slice(0, 10);

  const daily = await get<NetworkStats>(
    network(`from=${DAY}&to=${nextDayText}`),
  );
  const windowed = await get<NetworkWindowStats>(
    network(windowQuery(DAY_START, nextDay + 24 * HOUR, [nextDay])),
  );

  assert.equal(windowed.status, 200);
  assert.deepEqual(
    windowed.body.buckets.map((bucket) => [
      bucket.coverage,
      bucket.free,
      bucket.paid,
    ]),
    daily.body.days.map((day) => [
      day.coverage.state,
      totalsOnly(day.free),
      totalsOnly(day.paid),
    ]),
  );
});

void test('every network window answer is one batch over the hourly aggregate key', async () => {
  const database = createCollectorD1();
  insertReceipt(database, { receivedAt: DAY_START + 25 * HOUR });
  await runAggregation(database, NOW, DEVNET_CHAIN);
  const get = windowCollector(database, NOW);
  const before = database.log.length;

  await get(network(windowQuery(NEXT_HOUR - 24 * HOUR, NEXT_HOUR)));

  const statements = database.log.slice(before);
  assert.equal(new Set(statements.map((entry) => entry.batch)).size, 1);
  const plans = statements.map((statement) =>
    database.raw
      .prepare('EXPLAIN QUERY PLAN ' + statement.sql)
      .all(...statement.params)
      .map((row) => String(row.detail)),
  );
  assert.ok(
    plans.some((plan) =>
      plan.some((detail) =>
        /SEARCH collector_agg_seller_hourly USING .*PRIMARY KEY|SEARCH collector_agg_seller_hourly USING INDEX sqlite_autoindex/.test(
          detail,
        ),
      ),
    ),
    plans.join(' / '),
  );
  for (const plan of plans)
    assert.ok(
      !plan.some((detail) =>
        /^SCAN collector_(receipts|observations|agg_seller_hourly)$/.test(
          detail,
        ),
      ),
      plan.join(' | '),
    );
});

void test('all time lifts the span limit, never the bucket cap', async () => {
  const database = createCollectorD1();
  insertReceipt(database, { receivedAt: DAY_START + HOUR });
  await runAggregation(database, NOW, DEVNET_CHAIN);
  const get = windowCollector(database, NOW);
  const longAgo = DAY_START - (AGGREGATES.maxRangeDays + 10) * 24 * HOUR;

  const all = await get<NetworkWindowStats & { range?: string }>(
    network(windowQuery(longAgo, NEXT_HOUR, [DAY_START], true)),
  );
  assert.equal(all.status, 200);
  assert.equal(all.body.range, 'all');
  assert.deepEqual(headline(all.body), [0, 1]);

  const bounded = await get(network(windowQuery(longAgo, NEXT_HOUR)));
  assert.equal(bounded.status, 400);
});

void test('window queries off the UTC hour grid, past the hour in progress, malformed or not canonical are refused before any read', async () => {
  const database = createCollectorD1();
  const get = windowCollector(database, NOW);
  const start = NEXT_HOUR - 24 * HOUR;
  const hourly = (count: number) =>
    Array.from({ length: count }, (_, index) => start + (index + 1) * HOUR);
  const wide = NEXT_HOUR - 120 * HOUR;
  const tooMany = Array.from(
    { length: 100 },
    (_, index) => wide + (index + 1) * HOUR,
  );
  for (const query of [
    `start=${start}`,
    `end=${NEXT_HOUR}`,
    `end=${NEXT_HOUR}&start=${start}`,
    windowQuery(start + 5 * MINUTE, NEXT_HOUR),
    windowQuery(start, NEXT_HOUR - 5 * MINUTE),
    windowQuery(start, NOW),
    windowQuery(start, NEXT_HOUR + HOUR),
    windowQuery(start, NEXT_HOUR, [start + 30 * MINUTE]),
    windowQuery(start, NEXT_HOUR, [start]),
    windowQuery(start, NEXT_HOUR, [NEXT_HOUR]),
    windowQuery(start, NEXT_HOUR, [start + 2 * HOUR, start + HOUR]),
    windowQuery(start, NEXT_HOUR, [start + HOUR, start + HOUR]),
    windowQuery(wide, NEXT_HOUR, tooMany),
    windowQuery(NEXT_HOUR, start),
    `start=0${start}&end=${NEXT_HOUR}`,
    `start=-${start}&end=${NEXT_HOUR}`,
    `start=${start}&end=${NEXT_HOUR}&cuts=`,
    `start=${start}&end=${NEXT_HOUR}&from=${DAY}`,
    `start=${start}&end=${NEXT_HOUR}&start=${start}`,
    `range=all&range=all&start=${start}&end=${NEXT_HOUR}`,
    `start=${start}&end=${NEXT_HOUR}&range=all`,
    `start=${start}&end=${NEXT_HOUR}&cuts=${start + HOUR}%2C${start + 2 * HOUR}`,
  ]) {
    const answer = await get<{ error: string }>(network(query));
    assert.equal(answer.status, 400, query);
    assert.equal(answer.body.error, 'INVALID_QUERY');
    assert.equal(answer.cache, 'no-store');
  }
  assert.equal(database.log.length, 0);
  const hours = await get<NetworkWindowStats>(
    network(windowQuery(start, NEXT_HOUR, hourly(23))),
  );
  assert.equal(hours.status, 200);
  assert.equal(hours.body.buckets.length, 24);
  const most = await get<NetworkWindowStats>(
    network(windowQuery(wide, NEXT_HOUR, tooMany.slice(0, 99))),
  );
  assert.equal(most.status, 200);
  assert.equal(most.body.buckets.length, 100);
});
