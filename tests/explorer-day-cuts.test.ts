import assert from 'node:assert/strict';
import test from 'node:test';

import { ALL_TIME, WINDOW, type BucketUnit } from '@gyblos/explorer/constants';
import { rollingWindow } from '@gyblos/explorer/range';

const HOUR = 3_600_000;
const ZONES = [
  'UTC',
  'Antarctica/Troll',
  'Australia/Lord_Howe',
  'America/Santiago',
  'Asia/Kathmandu',
  'Pacific/Chatham',
  'Asia/Kolkata',
  'America/New_York',
  'Europe/London',
  'Pacific/Marquesas',
  'Asia/Beirut',
  'America/Havana',
  'Pacific/Kiritimati',
  'Pacific/Pago_Pago',
  'America/St_Johns',
  'Africa/Casablanca',
  'Asia/Tehran',
  'Australia/Adelaide',
  'America/Asuncion',
  'Europe/Dublin',
  'America/Scoresbysund',
  'Asia/Gaza',
];
const UNTIL = Date.UTC(2045, 11, 31);

function referenceCuts(zone: string) {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const cuts = new Map<number, string>();
  let before = format.format(WINDOW.allStartMs - 1);
  for (let hour = WINDOW.allStartMs; hour < UNTIL; hour += HOUR) {
    const opening = format.format(hour + HOUR - 1);
    if (opening !== before) cuts.set(hour, opening);
    before = opening;
  }
  return cuts;
}

const UNIT = WINDOW.units;
const keep = {
  [UNIT.WEEK]: (day: string) => new Date(day).getUTCDay() === WINDOW.monday,
  [UNIT.MONTH]: (day: string) => day.endsWith(WINDOW.firstOfMonth),
  [UNIT.YEAR]: (day: string) => day.endsWith(WINDOW.firstOfYear),
} as const;

let seed = 7;
const random = () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
  return seed / 2 ** 31;
};
const instants = [
  ...Array.from(
    { length: 12 },
    () =>
      WINDOW.allStartMs +
      Math.floor(random() * (UNTIL - WINDOW.allStartMs - 40 * 24 * HOUR)),
  ),
  Date.UTC(2027, 2, 28, 12),
  Date.UTC(2027, 3, 4, 3),
  Date.UTC(2027, 9, 31, 1),
  Date.UTC(2045, 11, 30, 23, 59),
];

void test('local day cuts match an hour-by-hour reference in every zone', () => {
  for (const zone of ZONES) {
    const reference = referenceCuts(zone);
    const within = (start: number, end: number) =>
      [...reference].filter(([cut]) => cut > start && cut < end);
    for (const now of instants) {
      for (const days of [7, 30] as const) {
        const window = rollingWindow(days, now, zone);
        assert.deepEqual(
          window.cuts,
          within(window.start, window.end).map(([cut]) => cut),
          `${zone} ${days} ${new Date(now).toISOString()}`,
        );
      }
      const all = rollingWindow(ALL_TIME, now, zone);
      if (all.unit === UNIT.HOUR || all.unit === UNIT.DAY) continue;
      const filter = keep[all.unit];
      assert.deepEqual(
        all.cuts,
        within(all.start, all.end)
          .filter(([, day]) => filter(day))
          .map(([cut]) => cut),
        `${zone} all ${new Date(now).toISOString()}`,
      );
    }
  }
});

void test('All picks weeks while they fit the bucket limit, then months, then years', () => {
  const switches = [
    Date.UTC(2028, 4, 1),
    Date.UTC(2028, 6, 1),
    Date.UTC(2028, 8, 1),
    Date.UTC(2028, 10, 1),
    Date.UTC(2034, 8, 1),
    Date.UTC(2034, 11, 1),
    Date.UTC(2035, 2, 1),
    Date.UTC(2035, 5, 1),
  ];
  const seen = new Set<BucketUnit>();
  for (const zone of ['UTC', 'Antarctica/Troll', 'Asia/Kathmandu']) {
    const reference = referenceCuts(zone);
    for (const now of switches) {
      const all = rollingWindow(ALL_TIME, now, zone);
      const days = [...reference]
        .filter(([cut]) => cut > all.start && cut < all.end)
        .map(([, day]) => day);
      const weeks = days.filter(keep[UNIT.WEEK]).length;
      const months = days.filter(keep[UNIT.MONTH]).length;
      const expected: BucketUnit =
        weeks < WINDOW.maxBuckets
          ? UNIT.WEEK
          : months < WINDOW.maxBuckets
            ? UNIT.MONTH
            : UNIT.YEAR;
      assert.equal(
        all.unit,
        expected,
        `${zone} ${new Date(now).toISOString()}`,
      );
      seen.add(expected);
    }
  }
  assert.deepEqual([...seen].sort(), [UNIT.MONTH, UNIT.WEEK, UNIT.YEAR]);
});
