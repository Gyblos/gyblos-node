import assert from 'node:assert/strict';
import test from 'node:test';

import { emptyChartText } from '@gyblos/explorer/board-bar-scale';
import {
  noPayoutsText,
  noReceivedText,
  noTransactionsText,
  noUnservedText,
} from '@gyblos/explorer/empty-text';
import {
  costFigure,
  figureLabel,
  floorFigure,
  pricesDiffer,
  rateFigure,
  requestsFigure,
  usdcFigure,
} from '@gyblos/explorer/figures';
import { modelPrices } from '@gyblos/explorer/model-table';
import { modelOffers } from '@gyblos/explorer/offers';
import { firstShown } from '@gyblos/explorer/overview-activity';
import { sumReceived } from '@gyblos/explorer/received';
import { statsRows } from '@gyblos/explorer/stats-rows';
import { requestsKnown } from '@gyblos/explorer/usage';

const slots = ['2026-12-20', '2026-12-21', '2026-12-22'].map((day, index) => ({
  day,
  tick: day,
  start: index,
  end: index + 1,
}));
const requests = (headline: number) => ({ requests: { headline } });
const row = (
  coverage: 'final' | 'partial' | 'pending' | 'unknown',
  paid: number | null = null,
  free: number | null = null,
) => ({
  coverage,
  paid: paid === null ? null : requests(paid),
  free: free === null ? null : requests(free),
});
const flow = (over: object = {}) => ({
  day: 'd',
  settled: 0n,
  paidOut: 0n,
  fees: 0n,
  opens: 1,
  ...over,
});

void test('the stats table never writes a zero for a period nobody measured', () => {
  const rows = statsRows(
    slots,
    [row('unknown'), row('pending'), row('partial', 2)],
    [flow(), flow(), flow()],
  );
  assert.deepEqual(
    rows.map(({ paid, free }) => [paid, free]),
    [
      [2, 0],
      [null, null],
      [null, null],
    ],
  );
});

void test('zero requests is only said once some period was measured', () => {
  assert.equal(requestsKnown([row('pending'), row('unknown')]), false);
  assert.equal(requestsKnown([]), false);
  assert.equal(requestsKnown([row('final'), row('pending')]), true);
  assert.equal(requestsFigure(0, 0, false), null);
  assert.deepEqual(requestsFigure(0, 0, true), {
    single: { value: 0, kind: 'count' },
  });
});

void test('a total with periods missing is a lower bound, and nothing when it is zero', () => {
  assert.equal(figureLabel(floorFigure(usdcFigure(5n), true)), '$0.000005');
  assert.equal(figureLabel(floorFigure(usdcFigure(5n), false)), '≥ $0.000005');
  assert.equal(floorFigure(usdcFigure(0n), false), null);
  assert.equal(figureLabel(floorFigure(usdcFigure(0n), true)), '$0');
  assert.equal(floorFigure(null, true), null);
});

void test('nothing is trimmed from a range when its receipts could not be read', () => {
  const active = { gyblos: {} };
  const quiet = { gyblos: null };
  assert.equal(firstShown(null, [quiet, quiet, active]), 0);
  assert.equal(firstShown([row('unknown'), row('unknown')], [quiet]), 0);
  assert.equal(firstShown([row('unknown'), row('final')], [quiet, quiet]), 1);
});

const offer = (input: string, output: string) => ({
  modelId: 'm',
  variant: null,
  quantization: null,
  contextTokens: 8192,
  pricing: { inputAtomicPerMtok: input, outputAtomicPerMtok: output },
});

void test('the cost of a request is what one seller charges, never a mix of two', () => {
  const offers = [
    { input: 1, output: 10 },
    { input: 5, output: 2 },
  ];
  assert.equal(figureLabel(costFigure(offers, '2000', '500')), '$0.007000');
  assert.equal(figureLabel(costFigure(offers, '500', '2000')), '$0.006500');
  assert.equal(figureLabel(costFigure(offers, '', '')), '$0');
  assert.equal(
    figureLabel(costFigure([{ input: 0.1, output: 0 }], '1', '0')),
    '< $0.000001',
  );
});

void test('a cost reads "from" only when the sellers charge different prices', () => {
  const [one, other] = [
    { input: 1, output: 10 },
    { input: 1, output: 2 },
  ];
  assert.equal(pricesDiffer([one]), false);
  assert.equal(pricesDiffer([one, { ...one }]), false);
  assert.equal(pricesDiffer([one, other]), true);
});

void test('a lowest price says when other sellers charge more', () => {
  const prices = modelPrices(
    modelOffers([
      offer('1000000', '9'),
      offer('5000000', '9'),
      offer('0', '0'),
    ]),
  );
  assert.deepEqual(prices, {
    input: 1,
    output: 0.000009,
    above: { input: true, output: false },
  });
  assert.deepEqual(modelPrices(modelOffers([offer('0', '0')])), {
    input: 0,
    output: 0,
    above: { input: false, output: false },
  });
  assert.equal(modelOffers([]), null);
  assert.equal(modelPrices(null).input, null);
});

void test('a payout without a time makes the sum a lower bound', () => {
  const payout = {
    kind: 'distribute' as const,
    blockTime: null,
    recipients: ['owner'],
    amount: 5n,
    split: null,
    batched: false,
  };
  assert.equal(sumReceived([payout], 10).exact, false);
});

void test('a small success rate is not written as none', () => {
  assert.equal(figureLabel(rateFigure(0.0004)), '< 0.1%');
  assert.equal(figureLabel(rateFigure(0.001)), '0.1%');
  assert.equal(figureLabel(rateFigure(0)), '0%');
});

void test('an empty list only says what was read', () => {
  const paid = (amount: bigint | null) => ({
    kind: 'distribute' as const,
    amount,
  });
  const deposit = { kind: 'open' as const, amount: 1n };
  assert.equal(noPayoutsText([deposit, paid(0n)], false), 'No payouts yet.');
  assert.equal(
    noPayoutsText([deposit], true),
    'No payouts in the latest 50 transactions.',
  );
  for (const amount of [96n, null])
    assert.equal(
      noPayoutsText([deposit, paid(amount)], false),
      'The latest payouts have no amount of their own.',
    );
  assert.equal(noReceivedText(true), 'No payouts in this range.');
  assert.equal(
    noReceivedText(false),
    'The payouts of this range could not be added up.',
  );
  assert.equal(
    noUnservedText([row('final'), row('final')]),
    'Every request found a seller.',
  );
  assert.equal(
    noUnservedText([row('final'), row('unknown')]),
    'None recorded, but some days were not measured.',
  );
  assert.equal(noUnservedText([]), 'No complete day measured yet.');
  assert.equal(
    noUnservedText([row('unknown')]),
    'No complete day measured yet.',
  );
});

void test('an empty transaction list names the filter that emptied it', () => {
  const lists = [
    [{ days: 'all' }, 'No transactions yet.'],
    [{ days: 'all', type: 'payout' }, 'No transactions of this type.'],
    [{ days: 7, type: 'payout' }, 'No transactions in this range.'],
    [{ days: 7, before: '7-signature-0' }, 'No older transactions.'],
  ] as const;
  for (const [query, text] of lists)
    assert.equal(noTransactionsText({ before: null, ...query }), text);
});

void test('a chart without observations does not claim there was no activity', () => {
  assert.equal(
    emptyChartText([{ values: [null, null] }]),
    'No observations in this range',
  );
  assert.equal(
    emptyChartText([{ values: [null] }, { values: [0] }]),
    'No activity recorded in this range',
  );
});
