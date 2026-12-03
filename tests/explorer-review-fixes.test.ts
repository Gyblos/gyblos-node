import assert from 'node:assert/strict';
import test from 'node:test';

import * as collector from '@gyblos/explorer/collector';
import * as shape from '@gyblos/explorer/collector-shape';
import { NETWORKS } from '@gyblos/explorer/config';
import { LATENCY_BUCKETS_MS } from '@gyblos/explorer/constants';
import * as modelTable from '@gyblos/explorer/model-table';
import * as overview from '@gyblos/explorer/overview-activity';
import * as bars from '@gyblos/explorer/period-bars';
import * as range from '@gyblos/explorer/range';
import * as usage from '@gyblos/explorer/usage';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-11-28T06:10:00Z');

const latency = (sample: number) => {
  const counts = Array<number>(LATENCY_BUCKETS_MS.length + 1).fill(0);
  const index = LATENCY_BUCKETS_MS.findIndex((edge) => sample < edge);
  counts[index === -1 ? LATENCY_BUCKETS_MS.length : index] = 1;
  return {
    samples: 1,
    p50Ms: null,
    p95Ms: null,
    bucketsMs: [...LATENCY_BUCKETS_MS],
    counts,
  };
};

void test('All keeps buckets with indexed payouts before the first captured receipts', () => {
  const firstShown = Reflect.get(overview, 'firstShown');
  assert.equal(typeof firstShown, 'function');
  const unknown = { coverage: 'unknown' as const };
  const final = { coverage: 'final' as const };
  const paid = { gyblos: { paidOut: 1n } };
  const quiet = { gyblos: null };
  assert.equal(firstShown([unknown, unknown, final], [quiet, paid, quiet]), 1);
  assert.equal(firstShown([unknown, final], [quiet, quiet]), 1);
  assert.equal(firstShown(null, [quiet, paid]), 1);
  assert.equal(firstShown(null, [quiet, quiet]), 2);
});

void test('UTC-day model measurements show even without rolling receipts', () => {
  const observed = {
    modelId: 'measured',
    variant: null,
    quantization: null,
    free: null,
    paid: {
      observed: {
        buyerFirstToken: latency(1500),
        engineSpeed: { samples: 2, p50MinTokensPerSecond: 20 },
      },
    },
  };
  const rows = Reflect.apply(modelTable.modelRows, undefined, [
    new Map(),
    [],
    [observed],
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].paid, null);
  assert.equal(rows[0].seen?.paid?.buyerFirstToken, 2000);
  assert.equal(rows[0].seen?.paid?.engineSpeed, 20);
});

void test('changes compare fully elapsed periods of equal length', () => {
  const elapsedWindow = Reflect.get(range, 'elapsedWindow');
  assert.equal(typeof elapsedWindow, 'function');
  for (const days of [1, 7, 30] as const) {
    const window = range.rollingWindow(days, NOW, 'UTC');
    const elapsed = elapsedWindow(window, NOW);
    assert.ok(elapsed.end <= NOW, String(days));
    assert.equal(elapsed.end - elapsed.start, window.end - window.start);
    assert.equal(elapsed.end % HOUR, 0);
    assert.deepEqual(elapsed.cuts, []);
    assert.equal(range.previousWindow(elapsed).end, elapsed.start);
  }
});

void test('a baseline that starts before the collector history is never compared', () => {
  const comparableSource = Reflect.get(overview, 'comparableSource');
  const captured = Date.parse('2026-11-16T00:00:00Z');
  const source = (start: number, historyStart: number | null = captured) => ({
    start,
    historyStart,
    days: [{ day: 'a', coverage: 'final' as const, free: null, paid: null }],
    version: 4,
    updated: null,
  });
  const current = source(captured + 30 * 24 * HOUR);
  assert.equal(comparableSource(current, source(captured - HOUR)), null);
  assert.equal(comparableSource(current, source(captured, null)), null);
  const baseline = source(captured);
  assert.equal(comparableSource(current, baseline), baseline);
});

void test('the window historyStart is read at the boundary', async (context) => {
  const window = range.rollingWindow(1, NOW, 'UTC');
  const slots = [{ day: 'whole' }];
  for (const [historyStart, expected] of [
    [Date.parse('2026-11-16T00:00:00Z'), Date.parse('2026-11-16T00:00:00Z')],
    [null, null],
    ['2026-11-16', 'rejected'],
    [Date.parse('2026-11-16T05:00:00Z'), 'rejected'],
  ] as const) {
    context.mock.method(globalThis, 'fetch', async () =>
      Response.json({
        start: window.start,
        end: window.end,
        historyStart,
        buckets: [
          {
            start: window.start,
            end: window.end,
            coverage: 'final',
            free: null,
            paid: null,
          },
        ],
      }),
    );
    const network = await collector.getWindowNetwork(
      { ...window, cuts: [] },
      slots,
      false,
      NETWORKS.devnet,
    );
    if (expected === 'rejected') assert.equal(network, null);
    else assert.equal(Reflect.get(network ?? {}, 'historyStart'), expected);
    context.mock.restoreAll();
  }
});

void test('a 22-hour local day keeps its own midnight and its Monday', () => {
  const zone = 'Antarctica/Troll';
  const now = Date.parse('2027-03-31T12:00:00Z');
  const slots = range.windowSlots(range.rollingWindow(7, now, zone), zone, now);
  const short = slots.find((slot) => slot.day === '2027-03-28');
  assert.ok(short);
  assert.equal(short.end - short.start, 22 * HOUR);
  assert.ok(slots.some((slot) => slot.day === '2027-03-29'));
  const all = range.rollingWindow(
    'all',
    Date.parse('2027-04-10T12:00:00Z'),
    zone,
  );
  assert.ok(all.cuts.includes(Date.parse('2027-03-28T22:00:00Z')));
});

void test('payout bars read chain coverage, and slots carry no unused markers', () => {
  const payoutNotes = Reflect.get(bars, 'payoutNotes');
  assert.equal(typeof payoutNotes, 'function');
  const slots = range.windowSlots(
    range.rollingWindow(1, NOW, 'UTC'),
    'UTC',
    NOW,
  );
  assert.equal('blockStart' in slots[0]!, false);
  const paid = slots.map((_, index) => (index === 0 ? null : 1n));
  const notes = payoutNotes(slots, paid);
  assert.equal(notes[0], 'not indexed');
  assert.equal(notes[1], undefined);
  assert.equal(notes.at(-1), 'so far');
});

const demandDay = (
  day: string,
  ranked: number,
  demandTotal: number | undefined,
  state = 'final',
) =>
  shape.parseNetworkDay({
    day,
    coverage: { state },
    free: null,
    paid: null,
    observed: null,
    demand: ranked
      ? [
          {
            modelId: 'listed',
            unserved: ranked,
            refusedBeforeSelection: 0,
            connectFailed: 0,
          },
        ]
      : [],
    ...(demandTotal === undefined ? {} : { demandTotal }),
  });
const completeDays = (days: ReturnType<typeof demandDay>[]) => ({
  days,
  models: [],
  buyerTotals: null,
  version: 4,
  error: null,
});

void test('the weekly unserved change sums each day total, not the ranked list', () => {
  const recent = completeDays([demandDay('2026-11-17', 5, 120)]);
  const earlier = completeDays([demandDay('2026-11-10', 60, 80)]);
  assert.deepEqual(usage.unservedBaseline(recent, earlier), {
    current: 120,
    previous: 80,
  });
});

void test('a captured week without unmet requests still compares, missing data does not', () => {
  const earlier = completeDays([demandDay('2026-11-10', 50, 50)]);
  const quiet = completeDays([demandDay('2026-11-17', 0, 0)]);
  assert.deepEqual(usage.unservedBaseline(quiet, earlier), {
    current: 0,
    previous: 50,
  });
  const pending = completeDays([demandDay('2026-11-17', 0, 0, 'pending')]);
  assert.equal(usage.unservedBaseline(pending, earlier), null);
  const unknown = completeDays([demandDay('2026-11-17', 0, undefined)]);
  assert.equal(usage.unservedBaseline(unknown, earlier), null);
  assert.equal(usage.unservedBaseline(completeDays([]), earlier), null);
});

void test('a payout bar names its chain coverage, other bars their receipt note', () => {
  const barNote = Reflect.get(bars, 'barNote');
  assert.equal(typeof barNote, 'function');
  const bar = { note: 'pending', paidNote: 'not indexed' };
  assert.equal(barNote(bar, 'paidOut'), 'not indexed');
  assert.equal(barNote(bar, 'tokens'), 'pending');
});

void test('hourly bars keep the minutes of half and quarter hour zones', () => {
  for (const [zone, minutes] of [
    ['Asia/Kathmandu', ':45'],
    ['Asia/Kolkata', ':30'],
  ] as const) {
    const window = range.rollingWindow(1, NOW, zone);
    const slots = range.windowSlots(window, zone, NOW);
    const ticks = bars
      .periodBars(
        slots.map((slot) => ({
          day: slot.day,
          tokens: 1,
          requests: 1,
          paidOut: null,
        })),
        slots,
      )
      .map((bar) => bar.tick);
    assert.equal(ticks.length, 24);
    assert.ok(
      ticks.every((tick) => tick.endsWith(minutes)),
      ticks.join(),
    );
  }
});
