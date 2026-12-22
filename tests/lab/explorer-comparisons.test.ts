import assert from 'node:assert/strict';
import test, { after, afterEach, before } from 'node:test';

import { modelHref } from '@gyblos/explorer/offers';
import { AGGREGATES } from '@gyblos/metrics-collector/constants';

import { startExplorer, type Explorer } from '../support/explorer-next';

type State = 'final' | 'pending';

const HOUR = AGGREGATES.hourMs;
const HISTORY_START = Date.UTC(2026, 0, 1);
const MODEL = {
  modelId: 'qwen3-fixture-model',
  variant: null,
  quantization: null,
};
const latency = {
  samples: 0,
  p50Ms: null,
  p95Ms: null,
  bucketsMs: [],
  counts: [],
};
const side = (requests: number) => ({
  requests: {
    headline: requests,
    bilateral: requests,
    sellerOnly: 0,
    disputed: 0,
  },
  outcomes: { completed: requests, failed: 0, cancelled: 0 },
  successRate: 1,
  tokens: { input: 1, output: 1, reasoning: 0, reasoningUnknown: 0 },
  sellerLatency: { firstToken: latency, total: latency },
});

function window(path: string, query: URLSearchParams, state: State) {
  const now = Date.now();
  const start = Number(query.get('start'));
  const end = Number(query.get('end'));
  const previous = end < now - 2 * HOUR;
  const requests = previous ? 10 : 20;
  const cuts = query.get('cuts')?.split(',').map(Number) ?? [];
  const points = [start, ...cuts, end];
  const envelope = {
    start,
    end,
    ...(query.get('range') ? { range: query.get('range') } : {}),
    historyStart: HISTORY_START,
    formulaVersion: AGGREGATES.formulaVersion,
    aggregatedAt: now,
  };
  if (path === '/stats/models')
    return {
      ...envelope,
      models: [
        { ...MODEL, free: { ...side(requests), sellers: 1 }, paid: null },
      ],
    };
  return {
    ...envelope,
    index: { backfillDone: true, updatedAt: now },
    buckets: points.slice(1).map((last, index) => ({
      start: points[index],
      end: last,
      coverage:
        previous && state === 'pending'
          ? 'pending'
          : last > now
            ? 'partial'
            : 'final',
      free: side(requests),
      paid: null,
    })),
  };
}

function days(path: string, query: URLSearchParams) {
  const to = query.get('to');
  const from = query.get('from') ?? to;
  const range = query.get('range') ? { range: query.get('range') } : {};
  if (path === '/stats/models') return { ...range, from, to, models: [] };
  return {
    ...range,
    from,
    to,
    days: [],
    aggregatedAt: null,
    formulaVersion: null,
  };
}

function sources(state: State) {
  const generatedAt = Date.now();
  const discovery = new Map<string, unknown>([
    [
      '/models/catalog',
      {
        generatedAt,
        models: [
          {
            id: MODEL.modelId,
            sellers: 1,
            family: 'qwen',
            lab: 'Alibaba · Qwen',
            source: 'rules',
            categories: [],
          },
        ],
      },
    ],
    ['/sellers', { next: null, sellers: [] }],
    [
      '/network',
      {
        generatedAt,
        truncated: false,
        counts: { online: 0, total: 0, offline: 0, unpublished: 0 },
        nodes: [],
      },
    ],
  ]);
  const stats = ['/stats/network', '/stats/models', '/stats/chain'];
  return (url: URL) =>
    stats.includes(url.pathname)
      ? url.searchParams.has('start')
        ? window(url.pathname, url.searchParams, state)
        : days(url.pathname, url.searchParams)
      : discovery.get(url.pathname);
}

const PATHS = ['/stats?range=7', modelHref(MODEL, 7)];

let explorer: Explorer;
before(async () => {
  explorer = await startExplorer();
});
afterEach(() => explorer.settled());
after(() => explorer.close());

void test('Usage and model changes compare fully captured windows', async () => {
  const { pages } = await explorer.render(sources('final'), PATHS);
  const [stats = '', model = ''] = pages;
  assert.match(stats, /\+100%/);
  assert.match(model, /\+100%/);
});

void test('Usage and model changes are dropped while a baseline bucket is pending', async () => {
  const { pages } = await explorer.render(sources('pending'), PATHS);
  const [stats = '', model = ''] = pages;
  assert.doesNotMatch(stats, /\+100%/);
  assert.match(stats, /No baseline/);
  assert.doesNotMatch(model, /\+100%/);
});

void test('all-time totals carry no comparison and count one bar per week', async () => {
  const { pages } = await explorer.render(sources('final'), [
    '/',
    '/stats',
    '/stats?metric=tokens',
    '/stats?metric=paidOut',
  ]);
  assert.equal(pages.length, 4);
  for (const html of pages) {
    assert.doesNotMatch(html, /\+100%/);
    assert.doesNotMatch(html, /No baseline/);
    assert.doesNotMatch(html, /vs previous/);
  }
  for (const html of pages.slice(1, 3))
    assert.match(html, />\d+ bars, one per week</);
});

void test('a finite total names the period its change compares with', async () => {
  const cases = [
    ['/?range=7', 'vs previous 7 days'],
    ['/stats?range=7', 'vs previous 7 days'],
    ['/stats?range=7&metric=tokens', 'vs previous 7 days'],
    ['/stats?range=30&metric=requests', 'vs previous 30 days'],
  ] as const;
  const { pages } = await explorer.render(
    sources('final'),
    cases.map(([path]) => path),
  );
  for (const [index, [path, comparison]] of cases.entries()) {
    const html = pages[index] ?? '';
    assert.match(html, /\+100%/, path);
    assert.ok(html.includes(`>${comparison}<`), path);
    assert.doesNotMatch(html, />\d+ days</, path);
  }
});

void test('a total without a baseline names no compared period', async () => {
  const { pages } = await explorer.render(sources('pending'), [
    '/?range=7',
    '/stats?range=7&metric=tokens',
  ]);
  assert.equal(pages.length, 2);
  for (const html of pages) {
    assert.match(html, /No baseline/);
    assert.doesNotMatch(html, />vs previous/);
  }
});
