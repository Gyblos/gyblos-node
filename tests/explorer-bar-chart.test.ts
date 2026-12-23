import assert from 'node:assert/strict';
import test from 'node:test';

import {
  axisLabels,
  axisText,
  peakBar,
  scaleTop,
  tickSteps,
} from '@gyblos/explorer/board-bar-scale';
import { figureText } from '@gyblos/explorer/board-figure-text';
import {
  amountPoints,
  chartSlots,
  sidePoints,
} from '@gyblos/explorer/chart-points';

void test('the axis ends at a round value above the tallest bar with a round middle', () => {
  for (const [value, top] of [
    [0, 0],
    [1, 2],
    [5, 6],
    [23, 24],
    [96, 100],
    [5215, 6000],
    [0.3, 0.4],
    [0.001721, 0.002],
  ] as const)
    assert.equal(scaleTop(value), top, String(value));
});

void test('the axis keeps room for its longest label, which can be the middle one', () => {
  assert.deepEqual(axisLabels(0.005, 'usdc'), {
    labels: ['0', '$0.0025', '$0.005'],
    longest: '$0.0025',
  });
  assert.equal(axisLabels(200, 'count').longest, '100');
});

void test('the axis and the readout never turn a small average into 0.0', () => {
  assert.equal(figureText(0.04, 'average'), '< 0.1');
  assert.equal(figureText(0, 'average'), '0');
  assert.equal(figureText(2.95, 'average'), '3');
  assert.equal(figureText(2.9, 'average'), '2.9');
  const top = scaleTop(0.04);
  assert.notEqual(axisText(top, 'average'), axisText(0, 'average'));
  assert.notEqual(axisText(top / 2, 'average'), axisText(0, 'average'));
  assert.equal(axisText(6000, 'count'), '6K');
  assert.equal(axisText(0.002, 'usdc'), '$0.002');
  assert.equal(axisText(0, 'usdc'), '0');
});

void test('a figure of zero USDC is short and other amounts keep every decimal', () => {
  assert.equal(figureText(0, 'usdc'), '$0');
  assert.equal(figureText('0.001721', 'usdc'), '$0.001721');
  assert.equal(figureText(null, 'usdc'), 'No observation');
});

void test('only a clear peak carries its value', () => {
  const points = (values: (number | null)[][]) =>
    values.map((row) => ({ values: row }));
  assert.deepEqual(
    peakBar(
      points([
        [1, 0],
        [3, 9],
        [2, null],
      ]),
    ),
    [1, 1],
  );
  assert.equal(peakBar(points([[0], [null]])), null);
  assert.equal(peakBar(points([[5], [5], [5], [5]])), null);
});

void test('ticks thin out so they never collide, more so on a phone', () => {
  assert.deepEqual(tickSteps(7), { wide: 1, phone: 2 });
  assert.deepEqual(tickSteps(3), { wide: 1, phone: 1 });
  assert.deepEqual(tickSteps(24), { wide: 4, phone: 8 });
  assert.deepEqual(tickSteps(30), { wide: 5, phone: 10 });
});

const totals = (headline: number) => ({
  requests: { headline, bilateral: 0, sellerOnly: 0, disputed: 0 },
});
const slot = { start: 0, end: 1, tick: '12-08', band: '2026-12' };

void test('a measured day without use is zero and an unmeasured day has no value', () => {
  const days = [
    { day: '2026-12-08', coverage: 'final', free: totals(2), paid: null },
    { day: '2026-12-09', coverage: 'final', free: null, paid: null },
    { day: '2026-12-10', coverage: 'pending', free: null, paid: null },
  ] as unknown as Parameters<typeof sidePoints>[1];
  const slots = days!.map((day) => ({ ...slot, day: day.day }));
  assert.deepEqual(
    sidePoints(slots, days, (side) => side.requests.headline).map(
      (point) => point.values,
    ),
    [
      [0, 2],
      [0, 0],
      [null, null],
    ],
  );
});

void test('bars are labelled with short dates and keep their notes', () => {
  const [day, hour] = [
    chartSlots([{ ...slot, day: '2026-12-08', note: 'so far' }])[0],
    chartSlots([{ ...slot, day: '2026-12-08 14:00', tick: '14:00' }])[0],
  ];
  assert.deepEqual(day, {
    id: '2026-12-08',
    label: 'Dec 8',
    tick: 'Dec 8',
    note: 'so far',
  });
  assert.deepEqual(hour, {
    id: '2026-12-08 14:00',
    label: 'Dec 8, 14:00',
    tick: '14:00',
  });
  assert.deepEqual(
    amountPoints([{ ...slot, day: '2026-12-08' }], [1721n]).map(
      (point) => point.values,
    ),
    [[0.001721]],
  );
});
