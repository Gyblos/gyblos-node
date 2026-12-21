import { GROWTH_REPORT } from './constants';

const { isoDays, mondayOffsetMs, thursdayIndex, weekMs, weekOneDay } =
  GROWTH_REPORT;

const mondayIndexOf = (day: number) => (day + isoDays - 1) % isoDays;

export function weekStartOf(ms: number): number {
  return Math.floor((ms + mondayOffsetMs) / weekMs) * weekMs - mondayOffsetMs;
}

export function isoWeekLabel(ms: number): string {
  const day = new Date(ms);
  const thursday = Date.UTC(
    day.getUTCFullYear(),
    day.getUTCMonth(),
    day.getUTCDate() - mondayIndexOf(day.getUTCDay()) + thursdayIndex,
  );
  const isoYear = new Date(thursday).getUTCFullYear();
  const firstMonday = new Date(Date.UTC(isoYear, 0, weekOneDay));
  const firstThursday = Date.UTC(
    isoYear,
    0,
    weekOneDay - mondayIndexOf(firstMonday.getUTCDay()) + thursdayIndex,
  );
  const week = 1 + Math.round((thursday - firstThursday) / weekMs);
  return `${isoYear}-W${String(week).padStart(2, '0')}`;
}
