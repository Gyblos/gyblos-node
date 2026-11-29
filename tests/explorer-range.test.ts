import assert from 'node:assert/strict';
import { test } from 'node:test';

import { delta } from '@gyblos/explorer/board-delta';
import {
  dailyPayouts,
  dailySettled,
  parseChainStats,
} from '@gyblos/explorer/chain-shape';
import { parseNetworkDay } from '@gyblos/explorer/collector-shape';
import { pricePerMtok } from '@gyblos/explorer/format';
import { overviewActivity } from '@gyblos/explorer/overview-activity';
import { rollingWindow } from '@gyblos/explorer/range';

void test('overview reconciles observed tokens and daily points without filling gaps', () => {
  const latency = {
    samples: 0,
    p50Ms: null,
    p95Ms: null,
    bucketsMs: [],
    counts: [],
  };
  const side = (requests: number, input: number, output: number) => ({
    requests: {
      headline: requests,
      bilateral: requests,
      sellerOnly: 0,
      disputed: 0,
    },
    tokens: { input, output, reasoning: 12, reasoningUnknown: 0 },
    outcomes: { completed: requests, failed: 0, cancelled: 0 },
    successRate: 1,
    sellerLatency: { firstToken: latency, total: latency },
    activeSellers: 1,
    modelsServed: 1,
    buyers: null,
    withheld: true,
    authorizedAtomic: null,
  });
  const free = side(75, 40, 60);
  const paid = side(25, 0, 20);
  const dates = ['2026-11-15', '2026-11-16', '2026-11-17'];
  const source = {
    version: 4,
    updated: Date.parse('2026-11-18'),
    days: [
      parseNetworkDay({
        day: dates[0],
        free,
        paid,
        observed: null,
        demand: [],
      }),
    ],
  };
  const current = overviewActivity(dates, source);
  assert.deepEqual(
    current.points.map((point) => point.requests),
    [100, null, null],
  );
  assert.equal(current.tokens, 120);
  assert.equal(current.requests, 100);
  assert.equal(current.free?.tokens, 100);
  assert.deepEqual(
    current.points.map((point) => point.tokens),
    [120, null, null],
  );
  assert.equal(overviewActivity(dates, null).requests, null);
});

void test('a finalized empty receipt day is measured zero', () => {
  const day = '2026-11-16';
  const row = parseNetworkDay({
    day,
    free: null,
    paid: null,
    observed: null,
    demand: [],
    coverage: { state: 'final' },
  });
  const activity = overviewActivity([day], {
    days: [row],
    version: 4,
    updated: null,
  });
  assert.equal(activity.tokens, 0);
  assert.equal(activity.points[0]?.requests, 0);
});

void test('a malformed cached offer price stays unavailable', () => {
  for (const raw of ['', '  ', '1.4', '-2', '0x10', 'unavailable'])
    assert.equal(pricePerMtok(raw), '—');
  assert.equal(pricePerMtok('0'), 'Free');
});

void test('a fall from 100 to 80 unserved attempts is favorable', () => {
  assert.deepEqual(delta(80, 100, 'down'), {
    label: '-20%',
    direction: 'down',
    tone: 'good',
  });
});

void test('model labels name a recognized lab, else the id publisher or Unknown', async () => {
  const { modelIdentity, UNKNOWN_LAB } =
    await import('@gyblos/protocol/model-family');
  assert.equal(modelIdentity('qwen3-0.6b').lab, 'Alibaba · Qwen');
  assert.equal(
    modelIdentity('deepseek-ai/DeepSeek-R1-Distill-Qwen-7B').lab,
    'DeepSeek',
  );
  assert.equal(modelIdentity('acme/metadata-analyzer').lab, 'acme');
  assert.equal(modelIdentity('custom-local-model').lab, UNKNOWN_LAB);
  assert.equal(modelIdentity('acme/').lab, UNKNOWN_LAB);
  assert.equal(modelIdentity('unsloth/Qwen3-8B-GGUF').lab, 'Alibaba · Qwen');
});

const DAY_MS = 86_400_000;
const bucketsOf = (dates: readonly string[]) =>
  dates.map((day) => ({
    start: Date.parse(day),
    end: Date.parse(day) + DAY_MS,
    gyblosClaimed: null,
  }));
const chainOf = (
  dates: readonly string[],
  index: Record<string, unknown>,
  aggregatedAt: number | null = null,
) => ({
  ...parseChainStats(
    { aggregatedAt, index },
    bucketsOf(dates),
    dates.map((day) => ({ day })),
  ),
  error: null,
});

void test('zero payouts require an indexed bucket', () => {
  const dates = ['2026-11-17', '2026-11-18'];
  const chain = chainOf(dates, {
    backfillDone: true,
    historyFloorMs: Date.parse('2026-11-17'),
    updatedAt: Date.parse('2026-11-18'),
  });
  const stale = dailyPayouts(dates, chain);
  assert.equal(stale.complete, false);
  assert.deepEqual(stale.points, [0n, null]);
  assert.equal(stale.total, 0n);
  const fresh = dailyPayouts(dates, {
    ...chain,
    indexedAt: Date.parse('2026-11-19'),
  });
  assert.equal(fresh.complete, true);
  assert.deepEqual(fresh.points, [0n, 0n]);
});

void test('a bucket still in progress counts as indexed once the index ran within its interval', () => {
  const dates = ['2026-11-17', '2026-11-18'];
  const readAt = Date.parse('2026-11-18T12:00:00Z');
  const index = (updatedAt: number) =>
    chainOf(
      dates,
      {
        backfillDone: true,
        historyFloorMs: Date.parse('2026-11-17'),
        updatedAt,
      },
      readAt,
    );
  assert.deepEqual(dailyPayouts(dates, index(readAt - 5 * 60_000)).points, [
    0n,
    0n,
  ]);
  assert.deepEqual(dailyPayouts(dates, index(readAt - 60 * 60_000)).points, [
    0n,
    null,
  ]);
});

void test('an empty day before the chain history floor stays unknown', () => {
  const dates = ['2026-10-31', '2026-11-01'];
  const read = (floor: { historyFloorMs?: number }) =>
    chainOf(dates, {
      backfillDone: true,
      updatedAt: Date.parse('2026-11-03'),
      ...floor,
    });
  const covered = read({ historyFloorMs: Date.parse(dates[1]!) });
  assert.deepEqual(dailyPayouts(dates, covered), {
    complete: false,
    points: [null, 0n],
    total: 0n,
  });
  assert.deepEqual(
    dailySettled(covered).map((row) => row.settled),
    [null, 0n],
  );
  const legacy = read({});
  assert.deepEqual(dailyPayouts(dates, legacy).points, [null, null]);
  assert.deepEqual(
    dailySettled(legacy).map((row) => row.settles),
    [null, null],
  );
});

void test('lifetime activity begins at the first captured bucket', async () => {
  const { firstCaptured } = await import('@gyblos/explorer/overview-activity');
  const row = (coverage: 'unknown' | 'final' | 'partial') => ({
    day: coverage,
    coverage,
    free: null,
    paid: null,
    observed: null,
    demand: [],
  });
  assert.equal(firstCaptured([row('unknown'), row('unknown')]), 2);
  assert.equal(
    firstCaptured([row('unknown'), row('final'), row('partial')]),
    1,
  );
});

void test('24h is the last 24 hours and preserves its range in links', async () => {
  const { displayRange, parseRange } = await import('@gyblos/explorer/range');
  const { canonicalPageHref, rangeOf, readQuery, sectionRangeHref } =
    await import('@gyblos/explorer/paging');
  assert.equal(parseRange('24h'), 1);
  assert.equal(parseRange('1'), 1);
  assert.equal(displayRange(1), 'last 24 hours');
  assert.equal(canonicalPageHref({ range: '1' }), '/?range=24h');
  assert.equal(sectionRangeHref('', 'overview', 1), '/?overviewRange=24h');
  assert.equal(rangeOf(readQuery({ usageRange: '24h' }), 'usage'), 1);
});

void test('an explicit all-time chart survives switching the overview period', async () => {
  const { readQuery, queryHref } = await import('@gyblos/explorer/paging');
  const query = readQuery({ chartRange: 'all' });
  assert.equal(
    queryHref(query, { ranges: { overview: 7 } }),
    '/?overviewRange=7&chartRange=all',
  );
});

void test('published receipt changes compare observed samples from matching formulas', async () => {
  const { observedBaseline } =
    await import('@gyblos/explorer/overview-activity');
  assert.equal(observedBaseline(100, 2, 4, 4), 100);
  assert.equal(observedBaseline(100, 0, 4, 4), null);
  assert.equal(observedBaseline(100, 2, null, null), null);
  assert.equal(observedBaseline(100, 2, 4, 3), null);
  assert.equal(observedBaseline(0, 2, 4, 4), null);
});

void test('Network drill-down carries the chart period, metric and matching Stats tab through pagination', async () => {
  const { statsBreakdownHref, readQuery, queryHref, sectionRangeHref } =
    await import('@gyblos/explorer/paging');
  for (const metric of ['tokens', 'requests', 'paidOut'] as const) {
    const url = new URL(statsBreakdownHref(metric, 7), 'http://example.test');
    const query = readQuery(url.searchParams, url.pathname);
    assert.equal(query.days, 7);
    assert.equal(query.metric, metric);
    assert.equal(query.tab, metric === 'paidOut' ? 'payments' : 'usage');
    const next = new URL(queryHref(query, { pages: { daily: 2 } }), url);
    assert.equal(next.searchParams.get('metric'), metric);
    const newRange = new URL(
      sectionRangeHref(next.search, 'usage', 30, '/stats'),
      url,
    );
    assert.equal(newRange.searchParams.get('range'), '30');
    assert.equal(newRange.searchParams.get('metric'), metric);
    assert.equal(newRange.searchParams.has('dailyPage'), false);
  }
  assert.equal(readQuery({ chainDailyPage: '2' }, '/stats').tab, 'payments');
});

void test('every range ends with the hour in progress', () => {
  const now = Date.parse('2026-11-24T00:01:00Z');
  for (const days of [1, 7, 30, 'all'] as const)
    assert.equal(
      new Date(rollingWindow(days, now, 'UTC').end).toISOString(),
      '2026-11-24T01:00:00.000Z',
    );
});
