import type { ChartPoint } from '../components/board/constants';
import type { Totals, WindowDay } from './collector-shape';
import { TIME_ZONE, UNITS, WINDOW, type BucketUnit } from './constants';
import { usdcDecimal } from './format';
import type { Histogram } from './latency';
import { measured } from './overview-activity';
import type { Slot } from './range';
import { bucketNote } from './usage';

const LOCALE = 'en-US';
const SLOT_DATE = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?(?: (\d{2}:\d{2}))?/;
const LONGEST_DAY_HOURS = 26;

const named = (
  options: Intl.DateTimeFormatOptions,
  year: string,
  month: string,
  day = '1',
) =>
  new Intl.DateTimeFormat(LOCALE, {
    ...options,
    timeZone: TIME_ZONE.utc,
  }).format(Date.UTC(Number(year), Number(month) - 1, Number(day)));

export const dayText = (day: string) => {
  const [, year, month, date] = SLOT_DATE.exec(day) ?? [];
  return year && month && date
    ? named({ month: 'short', day: 'numeric' }, year, month, date)
    : day;
};

const pastOneDay = (slot: Slot) =>
  slot.end - slot.start > LONGEST_DAY_HOURS * UNITS.msPerHour;

function slotLabel(slot: Slot, weekly = pastOneDay(slot)) {
  const [, year, month, date, time] = SLOT_DATE.exec(slot.day) ?? [];
  if (!year || !month) return slot.day;
  if (!date) return named({ month: 'short', year: 'numeric' }, year, month);
  if (time) return `${dayText(slot.day)}, ${time}`;
  return weekly ? `Week of ${dayText(slot.day)}` : dayText(slot.day);
}

export function chartSlots(slots: readonly Slot[]) {
  const weekly = slots.some(pastOneDay);
  return slots.map((slot) => {
    const label = slotLabel(slot, weekly);
    const hour = slot.tick.includes(':');
    return {
      id: slot.day,
      label,
      tick: hour ? slot.tick : label.replace('Week of ', ''),
      ...(slot.note ? { note: slot.note } : {}),
    };
  });
}

export function valuePoints(
  slots: readonly Slot[],
  read: (index: number) => { values: (number | null)[]; note?: string },
): ChartPoint[] {
  return chartSlots(slots).map((slot, index) => ({ ...slot, ...read(index) }));
}

export function sidePoints(
  slots: readonly Slot[],
  days: readonly WindowDay[] | null,
  pick: (side: Totals) => number,
): ChartPoint[] {
  return valuePoints(slots, (index) => {
    const row = days?.[index];
    const empty = measured(row?.coverage) ? 0 : null;
    const note = bucketNote(row?.coverage ?? null, slots[index]?.note);
    return {
      values: [
        row?.paid ? pick(row.paid) : empty,
        row?.free ? pick(row.free) : empty,
      ],
      ...(note ? { note } : {}),
    };
  });
}

export const amountPoints = (
  slots: readonly Slot[],
  amounts: readonly (bigint | null)[],
) =>
  valuePoints(slots, (index) => {
    const amount = amounts[index] ?? null;
    return { values: [amount === null ? null : Number(usdcDecimal(amount))] };
  });

const LEAST_BUCKETS = 3;
const seconds = (ms: number) => ms >= UNITS.msPerSecond;
const duration = (ms: number, unit = true) => {
  const value = seconds(ms) ? ms / UNITS.msPerSecond : ms;
  return unit ? `${value} ${seconds(ms) ? 's' : 'ms'}` : String(value);
};

function bucketLabel(lower: number | undefined, upper: number | undefined) {
  if (upper === undefined)
    return lower === undefined ? '' : `≥ ${duration(lower)}`;
  if (lower === undefined) return `< ${duration(upper)}`;
  const sameUnit = seconds(lower) === seconds(upper);
  return `${duration(lower, !sameUnit)}–${duration(upper)}`;
}

function edgeTexts(edges: readonly (number | undefined)[]) {
  const unitAt = edges.length - (edges.at(-1) === undefined ? 2 : 1);
  return edges.map((edge, index) =>
    edge === undefined
      ? ''
      : `${edge / UNITS.msPerSecond}${index === unitAt ? ' s' : ''}`,
  );
}

export function latencyChart(
  paid: Histogram | null | undefined,
  free: Histogram | null | undefined,
): { points: ChartPoint[]; edges: string[] } {
  const bounds = (paid?.samples ? paid : free)?.bucketsMs ?? [];
  const bars = [...bounds, undefined].map((upper, index) => {
    const label = bucketLabel(bounds[index - 1], upper);
    return {
      id: label,
      label,
      tick: label,
      values: [paid?.counts[index] ?? 0, free?.counts[index] ?? 0],
    };
  });
  const filled = bars.map((bar) => bar.values.some((value) => value > 0));
  const first = filled.indexOf(true);
  if (first < 0) return { points: [], edges: [] };
  const from = Math.min(first, bars.length - LEAST_BUCKETS);
  const to = Math.max(filled.lastIndexOf(true) + 1, from + LEAST_BUCKETS);
  return {
    points: bars.slice(from, to),
    edges: edgeTexts([undefined, ...bounds, undefined].slice(from, to + 1)),
  };
}

export function periodText(unit: BucketUnit, slots: readonly Slot[]) {
  const first = slots[0];
  if (unit === WINDOW.units.HOUR && first) return 'Per hour, last 24 hours';
  return first
    ? `Per ${unit}, since ${slotLabel(first).replace('Week of ', '')}`
    : `Per ${unit}`;
}
