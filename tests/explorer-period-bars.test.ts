import assert from 'node:assert/strict';
import test from 'node:test';

import { zoneFormat } from '@gyblos/explorer/format';
import { periodBars } from '@gyblos/explorer/period-bars';

const day = '2026-11-24';
const at = Date.parse(day);
const point = { day, tokens: 12, requests: 2, paidOut: '0.000003' } as const;
const samples = [{ at, tokens: 12, requests: 2, paidOut: 3n }];
const utc = zoneFormat('UTC');

void test('closed-day charts use measured half hours and withhold unreconciled totals', () => {
  const bars = periodBars([point], 1, samples, utc);
  assert.equal(bars.length, 48);
  assert.equal(bars[0]?.tokens, 12);
  assert.equal(bars[1]?.requests, 0);
  assert.equal(bars[0]?.paidOut, '0.000003');
  assert.equal(periodBars([point], 1, [], utc)[0]?.tokens, null);
  assert.equal(bars[0]?.day, '2026-11-24 00:00');
  assert.equal(bars[47]?.day, '2026-11-24 23:30');
});

void test('weekly charts divide each day into four six-hour blocks with two bars each', () => {
  const bars = periodBars([point], 7, samples, utc);
  assert.equal(bars.length, 8);
  assert.equal(bars.filter((row) => row.blockStart).length, 4);
  assert.equal(bars.at(-1)?.tick, '21');
});

void test('calendar charts include all dates of leap February across a month boundary', () => {
  const bars = periodBars(
    [
      { ...point, day: '2024-02-29' },
      { ...point, day: '2024-03-01' },
    ],
    30,
    [],
    utc,
  );
  assert.equal(bars.length, 60);
  assert.equal(bars[0]?.outside, true);
  assert.equal(bars[28]?.tokens, 12);
  assert.equal(bars[29]?.band, 'March 2024');
});

void test('intraday bars keep UTC buckets but read in the chosen zone across midnight', () => {
  const santiago = zoneFormat('America/Santiago');
  const bars = periodBars([point], 1, samples, santiago);
  assert.equal(bars.length, 48);
  assert.equal(bars[0]?.tokens, 12);
  assert.equal(bars[0]?.day, '2026-11-23 21:00 UTC−3');
  assert.equal(bars[0]?.tick, '21:00');
  assert.equal(bars[0]?.band, 'Nov 23');
  assert.equal(bars[6]?.day, '2026-11-24 00:00 UTC−3');
  assert.equal(bars[6]?.band, 'Nov 24');
  assert.equal(new Set(bars.map((row) => row.day)).size, 48);
  const week = periodBars([point], 7, samples, santiago);
  assert.deepEqual(
    week.map((row) => row.tick),
    ['21', '00', '03', '06', '09', '12', '15', '18'],
  );
  assert.deepEqual(
    week.filter((row) => row.blockStart).map((row) => row.tick),
    ['00', '06', '12', '18'],
  );
});

void test('intraday bars stay distinct through a repeated daylight-saving hour', () => {
  const fallBack = { ...point, day: '2026-11-01' };
  const bars = periodBars([fallBack], 1, [], zoneFormat('America/New_York'));
  assert.equal(new Set(bars.map((row) => row.day)).size, 48);
  assert.ok(bars.some((row) => row.day === '2026-11-01 01:00 UTC−4'));
  assert.ok(bars.some((row) => row.day === '2026-11-01 01:00 UTC−5'));
});

void test('weekly ticks keep the minutes of half and quarter hour zones', () => {
  const week = periodBars([point], 7, samples, zoneFormat('Asia/Kathmandu'));
  assert.deepEqual(
    week.map((row) => row.tick),
    ['05:45', '08:45', '11:45', '14:45', '17:45', '20:45', '23:45', '02:45'],
  );
  const kolkata = periodBars([point], 7, samples, zoneFormat('Asia/Kolkata'));
  assert.equal(kolkata[0]?.tick, '05:30');
});
