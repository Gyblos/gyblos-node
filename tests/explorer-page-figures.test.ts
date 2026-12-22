import assert from 'node:assert/strict';
import { test } from 'node:test';

import { latencyPoints, periodText } from '@gyblos/explorer/chart-points';
import { p95Text, requestCost } from '@gyblos/explorer/figures';
import { sumLatency } from '@gyblos/explorer/latency';
import { modelRequestPoints } from '@gyblos/explorer/model-page';
import { priceSince } from '@gyblos/explorer/offer-price-history';
import { sellerFilterHref } from '@gyblos/explorer/paging';
import { rollingWindow, windowSlots } from '@gyblos/explorer/range';
import { sellerSpeed } from '@gyblos/explorer/seller-profile';
import { receivedFigure, sumReceived } from '@gyblos/explorer/received';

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

const latency = (counts: number[]) => ({
  samples: counts.reduce((sum, count) => sum + count, 0),
  p50Ms: null,
  p95Ms: null,
  bucketsMs: [100, 200, 500, 1000],
  counts,
});

void test('first-token bars cover the filled buckets of both sides, three at least', () => {
  const points = latencyPoints(
    latency([0, 2, 0, 0, 0]),
    latency([0, 5, 1, 0, 0]),
  );
  assert.deepEqual(
    points.map(({ tick, values }) => [tick, values]),
    [
      ['100–200 ms', [2, 5]],
      ['200–500 ms', [0, 1]],
      ['500 ms–1 s', [0, 0]],
    ],
  );
  assert.deepEqual(
    latencyPoints(null, latency([0, 0, 0, 0, 3])).map(({ values }) => values),
    [
      [0, 0],
      [0, 0],
      [0, 3],
    ],
  );
  assert.deepEqual(latencyPoints(null, null), []);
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
  assert.equal(priceSince(history(points), 'a', OFFER), 5);
  assert.equal(priceSince(history([...points].reverse()), 'a', OFFER), 5);
  assert.equal(priceSince(history(points), 'b', OFFER), null);
  assert.equal(
    priceSince(history([period(1, 5), period(5, 8, 30n)]), 'a', OFFER),
    null,
  );
  assert.equal(
    priceSince(history(points, { truncated: true }), 'a', OFFER),
    null,
  );
  assert.equal(priceSince(history(points, { error: true }), 'a', OFFER), null);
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
  const prices = { input: 0.5, output: 2 };
  assert.equal(requestCost(prices, '2000', '500'), 0.002);
  assert.equal(requestCost(prices, '2,000', ''), 0.001);
  assert.equal(requestCost(prices, 'abc', '-5'), 0.00001);
});
