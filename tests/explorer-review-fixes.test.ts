import assert from 'node:assert/strict';
import test from 'node:test';

import * as collector from '@gyblos/explorer/collector';
import * as shape from '@gyblos/explorer/collector-shape';
import * as modelTable from '@gyblos/explorer/model-table';
import * as overview from '@gyblos/explorer/overview-activity';
import * as bars from '@gyblos/explorer/period-bars';
import * as range from '@gyblos/explorer/range';
import * as usage from '@gyblos/explorer/usage';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-11-28T06:10:00Z');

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

void test('hourly bars keep the minutes of half and quarter hour zones', () => {
  for (const [zone, minutes] of [
    ['Asia/Kathmandu', ':45'],
    ['Asia/Kolkata', ':30'],
  ] as const) {
    const window = range.rollingWindow(1, NOW, zone);
    const slots = range.windowSlots(window, zone, NOW);
    const ticks = slots.map((slot) => slot.tick);
    assert.equal(ticks.length, 24);
    assert.ok(
      ticks.every((tick) => tick.endsWith(minutes)),
      ticks.join(),
    );
  }
});
