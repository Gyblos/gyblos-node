import {
  ALL_TIME,
  COVERAGE_NOTES,
  COVERAGE_STATES,
  RANGE,
  TIME_ZONE,
  UNITS,
  WINDOW,
  type BucketUnit,
} from './constants';
import { zoneFormat } from './format';

export type RangeDays = (typeof RANGE.presets)[number];

export const displayRange = (days: RangeDays) =>
  days === ALL_TIME
    ? 'all time'
    : days === 1
      ? 'last 24 hours'
      : `last ${days} days`;

export const rangeValue = (days: RangeDays) =>
  days === 1 ? RANGE.dayParam : String(days);

export const previousRange = (days: RangeDays) =>
  days === 1 ? 'previous 24 hours' : `previous ${days} days`;

export type RangeSection = keyof typeof RANGE.sections;
export const RANGE_SECTIONS = Object.keys(RANGE.sections) as RangeSection[];

const RANGE_PARAMS = [
  RANGE.param,
  ...RANGE_SECTIONS.map((section) => RANGE.sections[section].param),
];

export function hasRangeAlias(read: (param: string) => unknown) {
  return RANGE_PARAMS.some((param) => {
    const value = read(param);
    return value === RANGE.legacyRange || value === '1';
  });
}

export const presetRange = (value: unknown): RangeDays | undefined =>
  value === RANGE.legacyRange
    ? ALL_TIME
    : RANGE.presets.find(
        (preset) => value === String(preset) || value === rangeValue(preset),
      );

// The preset the parameter names, or the default for anything else (missing, repeated, unknown).
export function parseRange(value: unknown): RangeDays {
  return presetRange(value) ?? RANGE.defaultDays;
}

export interface StatsWindow {
  start: number;
  end: number;
  cuts: number[];
  all: boolean;
  unit: BucketUnit;
}
export interface Slot {
  start: number;
  end: number;
  day: string;
  tick: string;
  band: string;
  note?: string;
}

const HOUR = UNITS.msPerHour;
const UNIT = WINDOW.units;
const TIME_START = RANGE.dayPrecision + 1;
const MONTH_LENGTH = 7;
const MONTH_DAY_START = 5;
const YEAR_LENGTH = 4;

const hourCeil = (at: number) => Math.floor(at / HOUR) * HOUR + HOUR;
const windowEnd = (now: number) => hourCeil(now - WINDOW.clockSkewMs);

const DAY_FORMAT: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
};
const ISO_DAY_LOCALE = 'en-CA';

function dayFormat(zone: string) {
  try {
    return new Intl.DateTimeFormat(ISO_DAY_LOCALE, {
      ...DAY_FORMAT,
      timeZone: zone,
    });
  } catch {
    return new Intl.DateTimeFormat(ISO_DAY_LOCALE, {
      ...DAY_FORMAT,
      timeZone: TIME_ZONE.utc,
    });
  }
}

function localDays(zone: string) {
  const format = dayFormat(zone);
  const dayAt = (at: number) => format.format(at);
  return {
    dayAt,
    opens: (hour: number) => dayAt(hour + HOUR - 1) !== dayAt(hour - 1),
    opening: (hour: number) => dayAt(hour + HOUR - 1),
  };
}

function dayCuts(start: number, end: number, zone: string) {
  const { dayAt } = localDays(zone);
  const cuts: number[] = [];
  let before = dayAt(start + HOUR - 1);
  for (let hour = start + HOUR; hour < end; hour += HOUR) {
    const opening = dayAt(hour + HOUR - 1);
    if (opening !== before) cuts.push(hour);
    before = opening;
  }
  return cuts;
}

function windowCuts(
  start: number,
  end: number,
  days: RangeDays,
  zone: string,
): { cuts: number[]; unit: BucketUnit } {
  if (days === 1)
    return {
      cuts: Array.from(
        { length: WINDOW.hoursPerDay - 1 },
        (_, index) => start + (index + 1) * HOUR,
      ),
      unit: UNIT.HOUR,
    };
  const cuts = dayCuts(start, end, zone);
  if (days !== ALL_TIME) return { cuts, unit: UNIT.DAY };
  const { opening } = localDays(zone);
  const coarser = [
    {
      unit: UNIT.WEEK,
      keep: (day: string) => new Date(day).getUTCDay() === WINDOW.monday,
    },
    {
      unit: UNIT.MONTH,
      keep: (day: string) => day.slice(MONTH_LENGTH) === WINDOW.firstOfMonth,
    },
    {
      unit: UNIT.YEAR,
      keep: (day: string) => day.slice(YEAR_LENGTH) === WINDOW.firstOfYear,
    },
  ];
  for (const { unit, keep } of coarser) {
    const kept = cuts.filter((cut) => keep(opening(cut)));
    if (kept.length < WINDOW.maxBuckets || unit === UNIT.YEAR)
      return { cuts: kept, unit };
  }
  return { cuts: [], unit: UNIT.YEAR };
}

export function rollingWindow(
  days: RangeDays,
  now: number,
  zone: string,
): StatsWindow {
  const end = windowEnd(now);
  const all = days === ALL_TIME;
  const start = all
    ? Math.min(WINDOW.allStartMs, end - HOUR)
    : end - days * UNITS.msPerDay;
  return { start, end, all, ...windowCuts(start, end, days, zone) };
}

export const lifetimeWindow = (now: number): StatsWindow => ({
  start: Math.min(WINDOW.allStartMs, windowEnd(now) - HOUR),
  end: windowEnd(now),
  cuts: [],
  all: true,
  unit: UNIT.YEAR,
});

export function elapsedWindow(window: StatsWindow, now: number): StatsWindow {
  const shift = window.end > now ? HOUR : 0;
  return {
    start: window.start - shift,
    end: window.end - shift,
    cuts: [],
    all: false,
    unit: window.unit,
  };
}

export function previousWindow(window: StatsWindow): StatsWindow {
  const length = window.end - window.start;
  return {
    start: window.start - length,
    end: window.start,
    cuts: [],
    all: false,
    unit: window.unit,
  };
}

export function windowQuery(window: StatsWindow, withCuts = true): string {
  const P = WINDOW.params;
  const parts = [
    ...(window.all ? [`${P.range}=${ALL_TIME}`] : []),
    `${P.start}=${window.start}`,
    `${P.end}=${window.end}`,
    ...(withCuts && window.cuts.length
      ? [`${P.cuts}=${window.cuts.join(WINDOW.cutSeparator)}`]
      : []),
  ];
  return `?${parts.join('&')}`;
}

function slotLabel(unit: BucketUnit, minute: string, day: string) {
  if (unit === UNIT.HOUR) return minute;
  if (unit === UNIT.YEAR) return day.slice(0, YEAR_LENGTH);
  return unit === UNIT.MONTH ? day.slice(0, MONTH_LENGTH) : day;
}

export function windowSlots(
  window: StatsWindow,
  days: RangeDays,
  zone: string,
  now: number,
): Slot[] {
  const format = zoneFormat(zone);
  const { opens, opening } = localDays(zone);
  const unit = days === 1 ? UNIT.HOUR : window.unit;
  const points = [window.start, ...window.cuts, window.end];
  const seen = new Set<string>();
  return points.slice(1).map((end, index) => {
    const start = points[index]!;
    const minute = format.minute(start);
    const day = opening(start);
    const label = slotLabel(unit, minute, day);
    const key = seen.has(label) ? format.zoned(start) : label;
    seen.add(key);
    const time = minute.slice(TIME_START);
    const partialStart = index === 0 && unit !== UNIT.HOUR && !opens(start);
    const note =
      end > now
        ? COVERAGE_NOTES[COVERAGE_STATES.PARTIAL]
        : partialStart
          ? `from ${unit === UNIT.DAY ? time : day}`
          : undefined;
    return {
      start,
      end,
      day: key,
      tick:
        unit === UNIT.HOUR
          ? time
          : unit === UNIT.MONTH || unit === UNIT.YEAR
            ? label
            : day.slice(MONTH_DAY_START),
      band:
        unit === UNIT.HOUR
          ? day
          : unit === UNIT.DAY
            ? day.slice(0, MONTH_LENGTH)
            : day.slice(0, YEAR_LENGTH),
      ...(note ? { note } : {}),
    };
  });
}

export function daySlots(from: number, to: number, zone: string) {
  const start = Math.floor(from / HOUR) * HOUR;
  const end = Math.max(hourCeil(to - 1), start + HOUR);
  const { opening } = localDays(zone);
  const points = [start, ...dayCuts(start, end, zone), end];
  return points.slice(1).map((last, index) => ({
    start: points[index]!,
    end: last,
    day: opening(points[index]!),
  }));
}
