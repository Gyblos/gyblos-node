import { sql, type SQL } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';

import { AGGREGATES, STATS_QUERY, WINDOWS } from './constants';
import { dayBounds, dayOfTime, type DayBounds } from './days';
import { number } from './sql-primitives';

export interface Bucket {
  start: number;
  end: number;
}
export interface StatsWindow extends Bucket {
  cuts: readonly number[];
  all: boolean;
}

const INSTANT = /^(0|[1-9][0-9]*)$/;
const Q = STATS_QUERY;

export function hourInstant(text: string | null): number | undefined {
  if (text === null || !INSTANT.test(text)) return undefined;
  const value = Number(text);
  return Number.isSafeInteger(value) && value % AGGREGATES.hourMs === 0
    ? value
    : undefined;
}

function windowSearch(window: StatsWindow): string {
  const parts = [
    ...(window.all ? [`${Q.range}=${AGGREGATES.allTimeRange}`] : []),
    `${Q.start}=${window.start}`,
    `${Q.end}=${window.end}`,
    ...(window.cuts.length
      ? [`${Q.cuts}=${window.cuts.join(Q.cutSeparator)}`]
      : []),
  ];
  return `?${parts.join('&')}`;
}

export const isWindowQuery = (url: URL) =>
  [Q.start, Q.end, Q.cuts].some((name) => url.searchParams.has(name));

export function parseWindow(
  url: URL,
  now: number,
  allowCuts: boolean,
): StatsWindow | undefined {
  const params = url.searchParams;
  const start = hourInstant(params.get(Q.start));
  const end = hourInstant(params.get(Q.end));
  const cutText = params.get(Q.cuts);
  const cuts = (cutText === null ? [] : cutText.split(Q.cutSeparator)).map(
    hourInstant,
  );
  if (start === undefined || end === undefined) return undefined;
  const window: StatsWindow = {
    start,
    end,
    cuts: cuts.filter((cut): cut is number => cut !== undefined),
    all: params.get(Q.range) === AGGREGATES.allTimeRange,
  };
  const points = [start, ...window.cuts, end];
  const ordered = points.every(
    (point, index) => index === 0 || point > points[index - 1]!,
  );
  return window.cuts.length === cuts.length &&
    url.search === windowSearch(window) &&
    (allowCuts || window.cuts.length === 0) &&
    ordered &&
    end - AGGREGATES.hourMs < now &&
    window.cuts.length < WINDOWS.maxBuckets &&
    (window.all || end - start <= AGGREGATES.maxRangeDays * AGGREGATES.dayMs)
    ? window
    : undefined;
}

export function bucketsOf(window: StatsWindow): Bucket[] {
  const points = [window.start, ...window.cuts, window.end];
  return points.slice(1).map((end, index) => ({ start: points[index]!, end }));
}

export function bucketOf(at: SQLiteColumn | SQL, cuts: readonly number[]) {
  if (!cuts.length) return sql<number>`${at} * 0`;
  const cases = cuts.map(
    (cut, index) => sql`when ${at} < ${number(cut)} then ${number(index)}`,
  );
  return sql<number>`case ${sql.join(cases, sql` `)} else ${number(cuts.length)} end`;
}

export function inHours(window: StatsWindow) {
  const hour = (at: number) => at / AGGREGATES.hourMs;
  return {
    start: hour(window.start),
    end: hour(window.end),
    cuts: window.cuts.map(hour),
  };
}

export function daysOverlapping(bucket: Bucket): DayBounds[] {
  const days: DayBounds[] = [];
  for (
    let day = dayBounds(dayOfTime(bucket.start));
    day && day.start < bucket.end;
    day = dayBounds(dayOfTime(day.end))
  )
    days.push(day);
  return days;
}
