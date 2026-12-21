import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { barAxis } from '@gyblos/explorer/board-bar-axis';
import { delta } from '@gyblos/explorer/board-delta';
import { hoveredPoint } from '@gyblos/explorer/board-hovered';
import { chainHistoryNote, dailySettled } from '@gyblos/explorer/chain-shape';
import { FETCH, HELP_TRIGGER, PAGE_LINKS } from '@gyblos/explorer/constants';
import { fetchJson } from '@gyblos/explorer/fetch-json';
import {
  percent,
  refreshAgeParts,
  settlementCount,
  tokensPerSecond,
  usdcDecimal,
  zoneFormat,
} from '@gyblos/explorer/format';
import { notOnline, parseNetworkStatus } from '@gyblos/explorer/network-status';
import { displayRange, parseRange } from '@gyblos/explorer/range';
import { completeDaysQuery } from '@gyblos/explorer/stats-window';
import { barsText, dailyRequests, usageMeta } from '@gyblos/explorer/usage';
import { modelFamily } from '@gyblos/protocol/model-family';

const realFetch = globalThis.fetch;
const realTimeout = AbortSignal.timeout.bind(AbortSignal);
afterEach(() => {
  globalThis.fetch = realFetch;
  AbortSignal.timeout = realTimeout;
});

void test('last update displays elapsed time from the last server render', () => {
  assert.equal(refreshAgeParts(-100), null);
  assert.equal(refreshAgeParts(0), null);
  assert.deepEqual(refreshAgeParts(5_100), { n: 5, unit: 's' });
  assert.deepEqual(refreshAgeParts(62_000), { n: 1, unit: 'm' });
  assert.deepEqual(refreshAgeParts(7_200_000), { n: 2, unit: 'h' });
  assert.deepEqual(refreshAgeParts(86_400_000), { n: 1, unit: 'd' });
});

void test('settlement counts use singular only for one settlement', () => {
  assert.equal(settlementCount(0), '0 settlements');
  assert.equal(settlementCount(1), '1 settlement');
  assert.equal(settlementCount(2), '2 settlements');
  assert.equal(settlementCount(1000), '1,000 settlements');
});

void test('percentages below one never round to complete', () => {
  for (const ratio of [0.9995, 0.9996, 0.9999, 1 - Number.EPSILON])
    assert.equal(percent(ratio), '99.9%');
});

void test('percentages keep consistent precision and ordinary rounding', () => {
  assert.equal(percent(1), '100.0%');
  assert.equal(percent(0), '0.0%');
  assert.equal(percent(0.1236), '12.4%');
  assert.equal(percent(0.999), '99.9%');
  assert.equal(percent(0.9984), '99.8%');
});

void test('amount bars allow fractional ticks so tiny USDC values retain their scale', () => {
  assert.deepEqual(barAxis(false), { hide: true, allowDecimals: true });
});

void test('request bars keep visible integer ticks by default and explicitly', () => {
  const counts = { hide: false, allowDecimals: false };
  assert.deepEqual(barAxis(), counts);
  assert.deepEqual(barAxis(true), counts);
});

void test('the range defaults to all public history and accepts the finite presets', () => {
  assert.equal(parseRange('7'), 7);
  assert.equal(parseRange('30'), 30);
  assert.equal(parseRange('90'), 'all');
  assert.equal(parseRange('all'), 'all');
  assert.equal(displayRange('all'), 'all time');
  assert.equal(displayRange(7), 'last 7 days');
  for (const value of [
    undefined,
    '',
    '8',
    '365',
    ['7'],
    '7d',
    7,
    '7.0',
    ' 7',
    '7e0',
  ])
    assert.equal(parseRange(value), 'all');
});

void test('figures published by UTC day only read the last complete UTC days', () => {
  const now = Date.parse('2026-11-18T13:45:00.000Z');
  assert.equal(
    completeDaysQuery(1, now).query,
    '?from=2026-11-17&to=2026-11-17',
  );
  assert.equal(
    completeDaysQuery(7, now).query,
    '?from=2026-11-11&to=2026-11-17',
  );
  assert.equal(
    completeDaysQuery(30, now).query,
    '?from=2026-10-19&to=2026-11-17',
  );
  assert.equal(completeDaysQuery('all', now).query, '?range=all&to=2026-11-17');
});

void test('a change says its direction and whether it is good news', () => {
  assert.deepEqual(delta(110, 100), {
    label: '+10%',
    direction: 'up',
    tone: 'good',
  });
  assert.deepEqual(delta(95, 100), {
    label: '-5.0%',
    direction: 'down',
    tone: 'bad',
  });
  assert.deepEqual(delta(95, 100, 'down'), {
    label: '-5.0%',
    direction: 'down',
    tone: 'good',
  });
  assert.deepEqual(delta(12n, 4n, 'none'), {
    label: '+200%',
    direction: 'up',
    tone: 'neutral',
  });
  assert.equal(delta(68, 0), null);
  assert.deepEqual(delta(0, 0), {
    label: '0%',
    direction: 'flat',
    tone: 'neutral',
  });
});

void test('a model mark comes from the family in its id', () => {
  const cases: [string, string | null][] = [
    ['qwen3-0.6b', 'qwen'],
    ['Qwen2.5-Coder-7B', 'qwen'],
    ['llama3.2:3b', 'meta'],
    ['mistral-small', 'mistral'],
    ['gemma3:4b', 'gemma'],
    ['deepseek-r1', 'deepseek'],
    ['phi4-mini', 'microsoft'],
    ['gpt-oss-20b', 'openai'],
    ['claude-sonnet', 'claude'],
    ['granite3.3', 'ibm'],
    ['unsloth/Qwen3-8B-GGUF', 'qwen'],
    ['acme/alpha-model', null],
    ['alpha-model', null],
    ['', null],
  ];
  for (const [id, family] of cases) assert.equal(modelFamily(id), family, id);
});

void test('daily series distinguish an unobserved day from a covered zero', () => {
  const requests = dailyRequests([
    {
      day: '2026-11-17',
      free: null,
      paid: null,
      observed: null,
      demand: [],
      origins: [],
      failures: [],
    },
  ] as unknown as Parameters<typeof dailyRequests>[0]);
  assert.deepEqual(requests, [{ day: '2026-11-17', free: null, paid: null }]);
  const settled = dailySettled({
    aggregatedAt: null,
    backfillDone: false,
    days: [
      {
        day: '2026-11-17',
        start: Date.parse('2026-11-17'),
        end: Date.parse('2026-11-18'),
        gyblos: null,
      },
    ],
    error: null,
  });
  assert.deepEqual(settled, [
    { day: '2026-11-17', settled: null, settles: null },
  ]);
});

const NODE = (fill: string) => fill.repeat(64);
const STATUS = {
  counts: { total: 3, online: 1, offline: 1, unpublished: 1 },
  nodes: [
    {
      nodeId: NODE('a'),
      state: 'online',
      firstSeenAt: 1,
      lastSeenAt: 3,
      models: ['qwen3-0.6b'],
    },
    {
      nodeId: NODE('b'),
      state: 'offline',
      firstSeenAt: 1,
      lastSeenAt: 2,
      models: [],
      name: 'Ada Lovelace',
    },
    {
      nodeId: NODE('c'),
      state: 'unpublished',
      firstSeenAt: null,
      lastSeenAt: null,
      models: [],
    },
  ],
  truncated: false,
  generatedAt: 4,
};

void test('the network status is read with its exact states', () => {
  const status = parseNetworkStatus(STATUS);
  assert.deepEqual(status.counts, STATUS.counts);
  assert.deepEqual(
    notOnline(status).map((node) => [node.nodeId, node.state]),
    [
      [NODE('b'), 'offline'],
      [NODE('c'), 'unpublished'],
    ],
  );
  assert.equal(status.nodes[2]?.lastSeenAt, null);
});

void test('a seller display name is read when present and null when absent', () => {
  const status = parseNetworkStatus(STATUS);
  assert.deepEqual(
    status.nodes.map((node) => node.name),
    [null, 'Ada Lovelace', null],
  );
  const cleared = { ...STATUS, nodes: [{ ...STATUS.nodes[0], name: null }] };
  assert.equal(parseNetworkStatus(cleared).nodes[0]?.name, null);
  assert.throws(() =>
    parseNetworkStatus({
      ...STATUS,
      nodes: [{ ...STATUS.nodes[1], name: 42 }],
    }),
  );
});

void test('an unknown state or a malformed status is refused', () => {
  const bad = (change: (copy: typeof STATUS) => unknown) => {
    const copy = structuredClone(STATUS);
    return () => parseNetworkStatus(change(copy));
  };
  assert.throws(
    bad((copy) => ({ ...copy, nodes: [{ ...copy.nodes[0], state: 'away' }] })),
  );
  assert.throws(
    bad((copy) => ({ ...copy, counts: { ...copy.counts, online: '1' } })),
  );
  assert.throws(bad((copy) => ({ ...copy, truncated: 'no' })));
  assert.throws(bad(() => null));
});

void test('an animated USDC amount is the exact decimal of its atomic units', () => {
  assert.equal(usdcDecimal(0n), '0');
  assert.equal(usdcDecimal(32n), '0.000032');
  assert.equal(usdcDecimal(1_500_000n), '1.5');
  assert.equal(usdcDecimal(123_456_789_012_345_678n), '123456789012.345678');
  assert.equal(usdcDecimal(-70n), '-0.00007');
});

void test('engine speed reads as the lower bound of its bucket, the first bucket as below it, none as no data', () => {
  assert.equal(tokensPerSecond(20), '≥ 20 tok/s');
  assert.equal(tokensPerSecond(1000), '≥ 1,000 tok/s');
  assert.equal(tokensPerSecond(0), '< 1 tok/s');
  assert.equal(tokensPerSecond(null), '—');
});

void test('a source that never answers is given up after the fetch timeout', async () => {
  // Node's timeout timer does not keep the process alive; this one does until the abort.
  const hold = setTimeout(() => undefined, 1000);
  let asked = 0;
  AbortSignal.timeout = (ms: number) => {
    asked = ms;
    return realTimeout(1);
  };
  // A fetch that answers only when its signal aborts, as a stalled connection would.
  globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(init.signal?.reason),
      );
    })) as typeof fetch;
  await assert.rejects(fetchJson('https://source.test/x', 'test'), {
    name: 'TimeoutError',
  });
  assert.equal(asked, FETCH.timeoutMs);
  clearTimeout(hold);
});

void test('the Usage note names the comparison only when the earlier span was read', () => {
  const at = Date.UTC(2026, 10, 19, 20, 10);
  const utcFormat = zoneFormat('UTC');
  assert.equal(
    usageMeta(30, at, true, utcFormat),
    'vs previous 30 days, updated 2026-11-19 20:10 UTC',
  );
  assert.equal(
    usageMeta(30, at, false, utcFormat),
    'updated 2026-11-19 20:10 UTC',
  );
  assert.equal(
    usageMeta(30, at, false, zoneFormat('America/Santiago')),
    'updated 2026-11-19 17:10 UTC−3',
  );
  assert.equal(usageMeta(30, null, true, utcFormat), 'no data yet');
});

void test('a chart hover picks a bar only at a real index, never the first day off the bars', () => {
  const days = ['10-01', '10-02'];
  assert.equal(hoveredPoint(days, 1), '10-02');
  assert.equal(hoveredPoint(days, '0'), '10-01');
  assert.equal(hoveredPoint(days, null), null);
  assert.equal(hoveredPoint(days, undefined), null);
  assert.equal(hoveredPoint(days, ''), null);
  assert.equal(hoveredPoint(days, 5), null);
  assert.equal(hoveredPoint(days, 1.5), null);
});

void test('chain figures say when the chain history is still being read', () => {
  assert.equal(chainHistoryNote(null), 'chain index starting');
  assert.equal(chainHistoryNote(false), 'reading chain history');
  assert.equal(chainHistoryNote(true), null);
});

void test('a help tap toggles its tooltip: the press itself never closes it', () => {
  assert.equal(HELP_TRIGGER.shouldCloseOnPress, false);
});

void test('both Stats series preserve UTC dates omitted by the source', () => {
  const dates = ['2026-11-20', '2026-11-21'];
  assert.deepEqual(
    dailyRequests([], dates),
    dates.map((day) => ({ day, free: null, paid: null })),
  );
  assert.deepEqual(
    dailySettled(
      {
        days: [],
        aggregatedAt: null,
        backfillDone: true,
        indexedAt: Date.parse('2026-11-22'),
        error: null,
      },
      dates,
    ),
    dates.map((day) => ({ day, settled: null, settles: null })),
  );
});

void test('a chart counts its bars in the unit they stand for', () => {
  assert.equal(barsText(3, 'week'), '3 bars, one per week');
  assert.equal(barsText(1, 'week'), '1 bar, one per week');
  assert.equal(barsText(25, 'hour'), '25 bars, one per hour');
});

void test('the menu describes what the Sellers page shows', () => {
  const sellers = PAGE_LINKS.find((link) => link.label === 'Sellers');
  assert.ok(sellers);
  assert.doesNotMatch(sellers.description, /earnings/);
});
