import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  chartSlots,
  latencyChart,
  periodText,
} from '@gyblos/explorer/chart-points';
import { buyersFigure, costFigure, p95Text } from '@gyblos/explorer/figures';
import { sumLatency } from '@gyblos/explorer/latency';
import { modelRequestPoints } from '@gyblos/explorer/model-page';
import { priceSince } from '@gyblos/explorer/offer-price-history';
import { sellerFilterHref } from '@gyblos/explorer/paging';
import { rollingWindow, windowSlots } from '@gyblos/explorer/range';
import {
  payoutsFigure,
  receivedFigure,
  sumReceived,
} from '@gyblos/explorer/received';
import { sellerSpeed } from '@gyblos/explorer/seller-profile';
import { statsRows } from '@gyblos/explorer/stats-rows';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 22, 15, 30);

const slotsOf = (days: 1 | 7) =>
  windowSlots(rollingWindow(days, NOW, 'UTC'), 'UTC', NOW);

void test('a chart says how its bars are cut and since when', () => {
  assert.equal(periodText('hour', slotsOf(1)), 'Per hour, last 24 hours');
  assert.equal(periodText('day', slotsOf(7)), 'Per day, since Dec 15');
  assert.equal(periodText('week', slotsOf(7)), 'Per week, since Dec 15');
  assert.equal(periodText('day', []), 'Per day');
});

void test('a week that has just begun is still named as a week', () => {
  const start = Date.parse('2026-12-14');
  const slot = (day: string, from: number, days: number) => ({
    day,
    tick: day,
    start: start + from * 24 * HOUR,
    end: start + (from + days) * 24 * HOUR,
  });
  const weeks = [slot('2026-12-14', 0, 7), slot('2026-12-21', 7, 0.5)];
  assert.deepEqual(
    chartSlots(weeks).map(({ label, tick }) => [label, tick]),
    [
      ['Week of Dec 14', 'Dec 14'],
      ['Week of Dec 21', 'Dec 21'],
    ],
  );
  assert.equal(chartSlots(weeks.slice(1))[0]?.label, 'Dec 21');
});

const latency = (counts: number[]) => ({
  samples: counts.reduce((sum, count) => sum + count, 0),
  p50Ms: null,
  p95Ms: null,
  bucketsMs: [100, 200, 500, 1000],
  counts,
});

void test('first-token bars cover the filled buckets of both sides, three at least', () => {
  const { points } = latencyChart(
    latency([0, 2, 0, 0, 0]),
    latency([0, 5, 1, 0, 0]),
  );
  assert.deepEqual(
    points.map(({ label, values }) => [label, values]),
    [
      ['100–200 ms', [2, 5]],
      ['200–500 ms', [0, 1]],
      ['500 ms–1 s', [0, 0]],
    ],
  );
  assert.deepEqual(
    latencyChart(null, latency([0, 0, 0, 0, 3])).points.map(
      ({ values }) => values,
    ),
    [
      [0, 0],
      [0, 0],
      [0, 3],
    ],
  );
  assert.deepEqual(latencyChart(null, null), { points: [], edges: [] });
});

void test('the first-token axis names the edges between bars in seconds, the unit once', () => {
  for (const [counts, edges] of [
    [
      [1, 0, 0, 0, 1],
      ['', '0.1', '0.2', '0.5', '1 s', ''],
    ],
    [
      [0, 1, 0, 1, 0],
      ['0.1', '0.2', '0.5', '1 s'],
    ],
  ] as const)
    assert.deepEqual(latencyChart(latency([...counts]), null).edges, edges);
});

const OFFER = {
  modelId: 'qwen3',
  variant: null,
  quantization: null,
  pricing: { inputAtomicPerMtok: '10', outputAtomicPerMtok: '20' },
};
const period = (at: number, end: number, output = 20n) => ({
  at,
  end,
  input: 10n,
  output,
});
const history = (points: ReturnType<typeof period>[], extra = {}) => ({
  error: false,
  truncated: false,
  hasPeriods: true,
  from: 0,
  to: 12,
  series: [
    {
      modelId: 'qwen3',
      variant: null,
      quantization: null,
      nodeId: 'a',
      points,
    },
  ],
  ...extra,
});

void test('the same price since the last change, across periods that repeat it', () => {
  const points = [period(1, 5, 30n), period(5, 8), period(8, 12)];
  const since = (
    given: Parameters<typeof history>[0],
    extra: object = {},
    node = 'a',
  ) => priceSince(history(given, { from: 0, ...extra }), node, OFFER);
  const changed = { at: 5, exact: true };
  assert.deepEqual(since(points), changed);
  assert.deepEqual(since([...points].reverse()), changed);
  assert.equal(since([]), null);
  assert.equal(since(points, {}, 'b'), null);
  assert.equal(since([period(1, 5), period(5, 8, 30n)]), null);
  assert.equal(since(points, { error: true }), null);
  assert.deepEqual(since(points, { truncated: true }), changed);
  assert.deepEqual(since(points.slice(1)), changed);
  const earlier = { at: 5, exact: false };
  assert.deepEqual(since(points.slice(1), { truncated: true }), earlier);
  assert.deepEqual(since(points.slice(1), { from: 5 }), earlier);
});

void test('the same price since the offer returned after a gap', () => {
  const points = [period(1, 5), period(8, 12)];
  const restarted = { at: 8, exact: true };
  assert.deepEqual(priceSince(history(points), 'a', OFFER), restarted);
  assert.deepEqual(
    priceSince(history(points, { truncated: true }), 'a', OFFER),
    restarted,
  );
});

const payout = (over: object = {}) => ({
  kind: 'distribute' as const,
  blockTime: NOW - HOUR,
  recipients: ['owner'],
  amount: 100n,
  batched: false,
  split: null,
  ...over,
});

void test('what a seller received is the sum of its own payouts in the range', () => {
  const batch = {
    paidOut: 9n,
    gyblosFees: 0n,
    programTreasury: 0n,
    refunded: 0n,
    channels: 2,
    unclassified: 0n,
  };
  const { totals, exact } = sumReceived(
    [
      payout(),
      payout({ amount: 23n }),
      payout({ recipients: ['other'], amount: 5n }),
      payout({ kind: 'open', amount: 1_000n }),
      payout({ blockTime: NOW - 48 * HOUR }),
    ],
    NOW - 24 * HOUR,
  );
  assert.deepEqual(
    [...totals],
    [
      ['owner', 123n],
      ['other', 5n],
    ],
  );
  assert.equal(exact, true);
  assert.equal(sumReceived([payout({ split: batch })], 0).exact, false);
  assert.equal(sumReceived([payout({ amount: null })], 0).exact, false);
});

const side = (headline: number) => ({ requests: { headline } });
const stat = (modelId: string, paid: number, free: number) => ({
  modelId,
  variant: null,
  quantization: null,
  paid: paid ? side(paid) : null,
  free: free ? side(free) : null,
});
const day = (paid: number, free: number) => ({
  day: 'd',
  coverage: 'final' as const,
  paid: paid ? side(paid) : null,
  free: free ? side(free) : null,
});

void test('a model gets a request chart only when its sellers account for every request', () => {
  const slots = slotsOf(7).slice(-2);
  const seller = (
    models: ReturnType<typeof stat>[],
    days: ReturnType<typeof day>[],
  ) => ({
    models,
    days,
    error: null,
  });
  const alone = seller([stat('qwen3', 3, 1)], [day(1, 0), day(2, 1)]);
  const total = stat('qwen3', 3, 1);
  assert.deepEqual(
    modelRequestPoints(slots, total, [alone])?.map(({ values }) => values),
    [
      [1, 0],
      [2, 1],
    ],
  );
  assert.equal(modelRequestPoints(slots, stat('qwen3', 4, 1), [alone]), null);
  const mixed = seller(
    [stat('qwen3', 3, 1), stat('kimi', 1, 0)],
    [day(2, 0), day(2, 1)],
  );
  assert.equal(modelRequestPoints(slots, total, [mixed]), null);
  assert.equal(modelRequestPoints(slots, total, []), null);
  assert.equal(modelRequestPoints(slots, undefined, [alone]), null);
});

void test('latency histograms are added bucket by bucket, and no samples is no histogram', () => {
  assert.deepEqual(
    sumLatency([latency([1, 0, 2, 0, 0]), null, latency([0, 0, 3, 1, 0])])
      ?.counts,
    [1, 0, 5, 1, 0],
  );
  assert.equal(sumLatency([null, undefined, latency([0, 0, 0, 0, 0])]), null);
});

void test('the seller filter keeps the range and the order, and goes back to the first page', () => {
  const search = 'range=7&sellersPage=2&sellersSort=output&verified=1';
  assert.equal(
    sellerFilterHref(search, 'free'),
    '/sellers?range=7&free=1&sellersSort=output',
  );
  assert.equal(
    sellerFilterHref(search, 'all'),
    '/sellers?range=7&sellersSort=output',
  );
  assert.equal(sellerFilterHref('free=1', 'verified'), '/sellers?verified=1');
});

void test('received amounts are a floor when a payout cannot be credited', () => {
  const totals = new Map([['owner', 5n]]);
  const figure = (over: object = {}, owner: string | null = 'owner') =>
    receivedFigure({ totals, exact: true, error: false, ...over }, owner);
  assert.deepEqual(figure(), { value: '0.000005', kind: 'usdc' });
  assert.deepEqual(figure({ exact: false }), {
    value: '0.000005',
    kind: 'usdc',
    prefix: '≥ ',
  });
  assert.deepEqual(figure({}, 'other'), { value: '0', kind: 'usdc' });
  assert.equal(figure({ exact: false }, 'other'), null);
  assert.equal(figure({}, null), null);
  assert.equal(figure({ error: true }), null);
});

void test('the payouts of an address are counted, and are a minimum when the list was cut', () => {
  const tx = (kind: 'distribute' | 'open', recipients: string[]) => ({
    kind,
    recipients,
  });
  const transactions = [
    tx('distribute', ['owner', 'treasury']),
    tx('distribute', ['other', 'owner']),
    tx('open', ['owner']),
  ];
  const read = { transactions, complete: true, error: false };
  assert.deepEqual(payoutsFigure(read, 'owner'), { value: 1, kind: 'count' });
  assert.deepEqual(payoutsFigure({ ...read, complete: false }, 'owner'), {
    value: 1,
    kind: 'count',
    prefix: '≥ ',
  });
  assert.deepEqual(payoutsFigure(read, 'nobody'), { value: 0, kind: 'count' });
  assert.equal(payoutsFigure({ ...read, complete: false }, 'nobody'), null);
  assert.equal(payoutsFigure({ ...read, error: true }, 'owner'), null);
});

void test("a seller's speed is shown only when one model accounts for it", () => {
  const served = (p50Min: number | null) => ({
    paid: { decode: { tokensPerSecond: { p50Min } } },
    free: null,
  });
  assert.equal(sellerSpeed([served(100)], 'paid'), 100);
  assert.equal(sellerSpeed([served(100), served(20)], 'paid'), null);
  assert.equal(sellerSpeed([served(100), served(null)], 'paid'), 100);
  assert.equal(sellerSpeed([served(100)], 'free'), null);
});

void test('the slowest five percent is told apart for paid and free', () => {
  const fast = latency([20, 0, 0, 0, 0]);
  const slow = latency([0, 0, 0, 0, 4]);
  assert.equal(p95Text(fast, null), 'p95 < 100 ms');
  assert.equal(p95Text(fast, slow), 'p95 < 100 ms paid, ≥ 60 s free');
  assert.equal(p95Text(null, null), null);
});

void test('the cost of a request comes from both prices, and bad input counts as none', () => {
  const cost = (input: string, output: string) =>
    costFigure([{ input: 0.5, output: 2 }], input, output).value;
  assert.equal(cost('2000', '500'), 0.002);
  assert.equal(cost('2,000', ''), 0.001);
  assert.equal(cost('abc', '-5'), 0.00001);
});

void test('the stats table lists only periods with activity, newest first', () => {
  const slots = slotsOf(7).slice(0, 4);
  const day = (index: number) => slots[index]!.day;
  const requests = (count: number) => ({ requests: { headline: count } });
  const usage = slots.map((slot, index) => ({
    day: slot.day,
    coverage: 'final' as const,
    paid: index === 0 ? requests(3) : null,
    free: index === 1 ? requests(4) : null,
  }));
  const money = (index: number, amounts: Partial<Record<string, unknown>>) => ({
    day: day(index),
    settled: 0n,
    paidOut: 0n,
    fees: 0n,
    opens: 0,
    ...amounts,
  });
  const chain = [
    money(0, { settled: 100n, paidOut: 90n, fees: 10n, opens: 1 }),
    money(1, { settled: null, paidOut: null, fees: null, opens: null }),
    money(2, {}),
    money(3, { opens: 2 }),
  ];
  assert.deepEqual(
    statsRows(slots, usage, chain).map(({ label, ...row }) => [
      label,
      row.paid,
      row.free,
      row.settled,
      row.fees,
      row.opens,
    ]),
    [
      ['Dec 18', 0, 0, 0n, 0n, 2],
      ['Dec 16', 0, 4, null, null, null],
      ['Dec 15', 3, 0, 100n, 10n, 1],
    ],
  );
  assert.equal(statsRows(slots, null, chain)[0]?.paid, null);
});

void test('a small number of buyers stays a bound', () => {
  assert.deepEqual(buyersFigure({ buyers: null, withheld: true }), {
    value: 5,
    kind: 'count',
    prefix: '< ',
  });
  assert.deepEqual(buyersFigure({ buyers: 7, withheld: false }), {
    value: 7,
    kind: 'count',
  });
  assert.equal(buyersFigure(null), null);
});
