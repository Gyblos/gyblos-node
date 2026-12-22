import type { Totals, WindowDay } from './collector-shape';
import { TIME_ZONE, UNITS } from './constants';
import { usdcDecimal } from './format';
import { measured } from './overview-activity';
import type { Slot } from './range';
import { bucketNote } from './usage';

export interface ChartPoint {
  id: string;
  label: string;
  tick: string;
  note?: string;
  values: (number | null)[];
}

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

function slotLabel(slot: Slot) {
  const [, year, month, date, time] = SLOT_DATE.exec(slot.day) ?? [];
  if (!year || !month) return slot.day;
  if (!date) return named({ month: 'short', year: 'numeric' }, year, month);
  if (time) return `${dayText(slot.day)}, ${time}`;
  return slot.end - slot.start > LONGEST_DAY_HOURS * UNITS.msPerHour
    ? `Week of ${dayText(slot.day)}`
    : dayText(slot.day);
}

export function chartSlots(slots: readonly Slot[]) {
  return slots.map((slot) => {
    const label = slotLabel(slot);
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
