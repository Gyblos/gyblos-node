import assert from 'node:assert/strict';
import test from 'node:test';

import { periodBars } from '@gyblos/explorer/period-bars';
import { rollingWindow, windowSlots } from '@gyblos/explorer/range';

const now = Date.parse('2026-11-28T06:10:00Z');
const zone = 'America/Santiago';

void test('each bar is one bucket, named and ticked in the chosen zone', () => {
  const window = rollingWindow(1, now, zone);
  const slots = windowSlots(window, 1, zone, now);
  const points = slots.map((slot) => ({
    day: slot.day,
    tokens: 12,
    requests: 2,
    paidOut: '0.000003' as const,
  }));
  const bars = periodBars(points, slots);
  assert.equal(bars.length, 24);
  assert.equal(bars.at(-1)?.tick, '03:00');
  assert.equal(bars.at(-1)?.note, 'so far');
  assert.equal(bars.at(-1)?.band, '2026-11-28');
  assert.equal(bars.filter((row) => row.blockStart).length, 4);
  assert.equal(bars[0]?.tokens, 12);
});

void test('daily bars carry the local day and mark a partial first day', () => {
  const window = rollingWindow(7, now, zone);
  const slots = windowSlots(window, 7, zone, now);
  const bars = periodBars(
    slots.map((slot) => ({
      day: slot.day,
      tokens: null,
      requests: null,
      paidOut: null,
    })),
    slots,
  );
  assert.equal(bars.length, 8);
  assert.equal(bars[0]?.note, 'from 04:00');
  assert.equal(bars[0]?.tick, '11-21');
  assert.equal(bars.at(-1)?.band, '2026-11');
});
