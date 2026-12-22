import assert from 'node:assert/strict';
import test, { afterEach, mock } from 'node:test';

import * as chainStats from '@gyblos/explorer/chain-stats';
import * as collector from '@gyblos/explorer/collector';
import { parseNetworkDay } from '@gyblos/explorer/collector-shape';
import { NETWORKS } from '@gyblos/explorer/config';
import { PAGING } from '@gyblos/explorer/constants';
import { readQuery, sectionRangeHref } from '@gyblos/explorer/paging';
import * as sellerStats from '@gyblos/explorer/seller-stats';
import * as statsWindow from '@gyblos/explorer/stats-window';
import * as usage from '@gyblos/explorer/usage';

const NOW = Date.parse('2026-11-18T13:45:00Z');
const NODE = 'a'.repeat(64);
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  mock.restoreAll();
});

function answer(
  extra: (url: URL) => Record<string, unknown>,
  urls: URL[] = [],
) {
  mock.method(Date, 'now', () => NOW);
  globalThis.fetch = (async (input: string | URL) => {
    const url = new URL(input);
    urls.push(url);
    return Response.json({
      from: url.searchParams.get('from'),
      to: url.searchParams.get('to'),
      aggregatedAt: 1,
      ...extra(url),
    });
  }) as typeof fetch;
  return urls;
}

const side = (buyers: number | null) => ({
  requests: { headline: 1, bilateral: 1, sellerOnly: 0, disputed: 0 },
  outcomes: { completed: 1, failed: 0, cancelled: 0 },
  successRate: 1,
  tokens: { input: 1, output: 1, reasoning: 0, reasoningUnknown: 0 },
  sellerLatency: {
    firstToken: {
      samples: 0,
      p50Ms: null,
      p95Ms: null,
      bucketsMs: [],
      counts: [],
    },
    total: { samples: 0, p50Ms: null, p95Ms: null, bucketsMs: [], counts: [] },
  },
  buyers,
  withheld: buyers === null,
  activeSellers: 1,
  modelsServed: 1,
});

void test('the previous complete UTC days are the span of equal length just before', () => {
  assert.equal(
    statsWindow.completeDaysQuery(7, NOW, true).query,
    '?from=2026-11-04&to=2026-11-10',
  );
  assert.equal(
    statsWindow.completeDaysQuery(1, NOW, true).query,
    '?from=2026-11-16&to=2026-11-16',
  );
});

void test('a complete UTC day keeps its buyers and relay share', () => {
  const day = parseNetworkDay({
    day: '2026-11-17',
    free: side(7),
    paid: side(null),
    observed: { routes: { direct: 4, relay: 3, unknown: 0 } },
    demand: [],
  });
  assert.equal(usage.buyersText(day.free), '7');
  assert.equal(usage.buyersText(day.paid), '< 5');
  assert.equal(usage.relayText(day), '42.9%');
});

void test('unserved demand changes against the previous complete UTC days', async () => {
  const demand = (unserved: number) => [
    {
      modelId: 'model',
      unserved,
      refusedBeforeSelection: 0,
      connectFailed: 0,
    },
  ];
  const urls = answer((url) => ({
    formulaVersion: 4,
    models: [],
    days: [
      {
        day: url.searchParams.get('to'),
        free: null,
        paid: null,
        observed: null,
        coverage: { state: 'final' },
        demandTotal: url.searchParams.get('to') === '2026-11-17' ? 80 : 100,
        demand: demand(url.searchParams.get('to') === '2026-11-17' ? 80 : 100),
      },
    ],
  }));
  const current = await collector.getCompleteDays(7, false, NETWORKS.devnet);
  const previous = await collector.getCompleteDays(7, true, NETWORKS.devnet);
  assert.ok(
    urls.some((url) => url.search === '?from=2026-11-04&to=2026-11-10'),
  );
  assert.deepEqual(usage.unservedBaseline(current, previous), {
    current: 80,
    previous: 100,
  });
  assert.equal(usage.unservedBaseline(current, null), null);
  assert.equal(
    usage.unservedBaseline(current, { ...previous, version: 3 }),
    null,
  );
});

void test('a seller page reads buyers per complete UTC day', async () => {
  const urls = answer(() => ({
    nodeId: NODE,
    days: [{ day: '2026-11-17', free: side(9), paid: null }],
    models: [],
  }));
  const result = await sellerStats.getSellerUtcDays(NODE, 7, NETWORKS.devnet);
  assert.equal(result.error, null);
  assert.equal(urls[0]?.pathname.endsWith(`/stats/sellers/${NODE}`), true);
  assert.equal(urls[0]?.search, '?from=2026-11-11&to=2026-11-17');
  assert.equal(usage.buyersText(result.days[0]?.free ?? null), '9');
});

void test('Payments reads the whole program per complete UTC day', async () => {
  const urls = answer(() => ({
    days: [
      {
        day: '2026-11-17',
        program: { transactions: 300, failed: 2 },
        gyblosClaimed: null,
      },
    ],
    index: { backfillDone: true, updatedAt: 1 },
  }));
  const result = await chainStats.getProgramDays(7, NETWORKS.devnet);
  assert.equal(urls[0]?.search, '?from=2026-11-11&to=2026-11-17');
  assert.deepEqual(result.days, [
    { day: '2026-11-17', program: { transactions: 300, failed: 2 } },
  ]);
});

void test('the UTC-day tables page on their own and reset with the range', () => {
  const query = readQuery(
    { utcDailyPage: '2', chainUtcDailyPage: '3' },
    '/stats',
  );
  assert.equal(query.pages.utcDaily, 2);
  assert.equal(query.pages.chainUtcDaily, 3);
  const next = new URL(
    sectionRangeHref(
      '?utcDailyPage=2&chainUtcDailyPage=3',
      'usage',
      7,
      '/stats',
    ),
    'https://explorer.example',
  );
  assert.equal(next.searchParams.has(PAGING.params.utcDaily), false);
  assert.equal(next.searchParams.has(PAGING.params.chainUtcDaily), false);
});

void test('unserved demand compares with the UTC days just before, and All with nothing', async () => {
  const urls = answer((url) => {
    const to = url.searchParams.get('to');
    return {
      formulaVersion: 4,
      models: [],
      days: [
        {
          day: to,
          free: null,
          paid: null,
          observed: null,
          coverage: { state: 'final' },
          demandTotal: to === '2026-11-17' ? 30 : 60,
          demand: [],
        },
      ],
    };
  });
  assert.deepEqual(await collector.getUnservedBaseline(7, NETWORKS.devnet), {
    current: 30,
    previous: 60,
  });
  const searches = urls.map((url) => url.search);
  assert.ok(searches.includes('?from=2026-11-11&to=2026-11-17'));
  assert.ok(searches.includes('?from=2026-11-04&to=2026-11-10'));
  assert.equal(
    await collector.getUnservedBaseline('all', NETWORKS.devnet),
    null,
  );
  assert.equal(urls.length, searches.length);
});
