import assert from 'node:assert/strict';

import { AGGREGATES } from '@gyblos/metrics-collector/constants';

import type { Answer } from './explorer-next';

const utcDay = (time: number) => new Date(time).toISOString().slice(0, 10);
const now = Date.now();
export const activeDay = utcDay(now - AGGREGATES.dayMs);
export const inactiveDay = utcDay(now - 2 * AGGREGATES.dayMs);

export type State = 'empty' | 'populated' | 'unavailable';

const latency = {
  samples: 0,
  p50Ms: null,
  p95Ms: null,
  bucketsMs: [],
  counts: [],
};
const freeSide = {
  requests: { headline: 7, bilateral: 7, sellerOnly: 0, disputed: 0 },
  outcomes: { completed: 3, failed: 4, cancelled: 0 },
  successRate: 3 / 7,
  tokens: { input: 1, output: 2, reasoning: 0, reasoningUnknown: 0 },
  sellerLatency: { firstToken: latency, total: latency },
};

function windowBuckets(query: URLSearchParams, state: State, now: number) {
  const cuts = query.get('cuts')?.split(',').map(Number) ?? [];
  const points = [query.get('start'), ...cuts, query.get('end')].map(Number);
  const active = Date.parse(activeDay);
  return points.slice(1).map((end, index) => ({
    start: points[index]!,
    end,
    coverage: end > now ? 'partial' : 'final',
    free:
      state === 'populated' && points[index]! <= active && active < end
        ? freeSide
        : null,
  }));
}

const STATS = ['network', 'models', 'chain'].map((name) => `/stats/${name}`);

function stats(path: string, query: URLSearchParams, state: State) {
  const generatedAt = Date.now();
  const range = query.get('range') ? { range: query.get('range') } : {};
  if (query.has('start'))
    return {
      ...range,
      start: Number(query.get('start')),
      end: Number(query.get('end')),
      aggregatedAt: generatedAt,
      formulaVersion: AGGREGATES.formulaVersion,
      index: { backfillDone: true, updatedAt: generatedAt },
      buckets: windowBuckets(query, state, generatedAt),
      models: [],
    };
  const to = query.get('to');
  const from = query.get('from') ?? to;
  assert.ok(from && to, 'a complete-day read requests explicit UTC bounds');
  const days = [];
  for (
    let day = Date.parse(from);
    day <= Date.parse(to);
    day += AGGREGATES.dayMs
  )
    days.push({ day: utcDay(day), free: null, paid: null, demand: [] });
  return path === '/stats/network'
    ? { ...range, from, to, days, aggregatedAt: null, formulaVersion: null }
    : { ...range, from, to, models: [] };
}

export function sources(state: State): Answer | null {
  const generatedAt = Date.now();
  const modelId = 'qwen3-fixture-model';
  const model = {
    modelId,
    contextTokens: 4096,
    pricing: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
  };
  const models = state === 'populated' ? [model] : [];
  const payloads = new Map<string, unknown>([
    [
      '/models/catalog',
      {
        generatedAt,
        models: [
          {
            id: modelId,
            sellers: 1,
            family: 'qwen',
            lab: 'Alibaba · Qwen',
            source: 'rules',
            categories: [],
          },
        ],
      },
    ],
    [
      '/sellers',
      {
        next: null,
        sellers: [
          {
            catalog: {
              record: {
                nodeId: 'fixture-node',
                owner: 'fixture-owner',
                models,
              },
            },
          },
        ],
      },
    ],
    [
      '/network',
      {
        generatedAt,
        truncated: false,
        counts: { online: 1, total: 1, offline: 0, unpublished: 0 },
        nodes: [],
      },
    ],
    ['/uptime', { firstSeenAt: generatedAt, windows: [] }],
  ]);
  if (state === 'unavailable') return null;
  return (url: URL) =>
    STATS.includes(url.pathname)
      ? stats(url.pathname, url.searchParams, state)
      : payloads.get(url.pathname);
}
