import type { WindowDay } from './collector-shape';
import { COVERAGE_STATES, type CoverageState } from './constants';

type Source = {
  days: readonly WindowDay[];
  version: number | null;
  updated: number | null;
} | null;

export const measured = (coverage: CoverageState | null | undefined) =>
  coverage === COVERAGE_STATES.FINAL || coverage === COVERAGE_STATES.PARTIAL;

export const fullyMeasured = (
  rows: readonly { coverage: CoverageState | null }[],
) => rows.length > 0 && rows.every((row) => measured(row.coverage));

export function comparableSource<
  T extends {
    start: number;
    historyStart: number | null;
    days: readonly WindowDay[];
    version: number | null;
  },
>(current: T | null | undefined, previous: T | null | undefined): T | null {
  return current &&
    previous &&
    previous.historyStart !== null &&
    previous.start >= previous.historyStart &&
    fullyMeasured(current.days) &&
    fullyMeasured(previous.days) &&
    current.version !== null &&
    current.version === previous.version
    ? previous
    : null;
}

export function firstShown(
  receipts: readonly { coverage: CoverageState | null }[] | null,
  chain: readonly { gyblos: unknown }[],
) {
  const length = Math.max(receipts?.length ?? 0, chain.length);
  for (let index = 0; index < length; index++)
    if (
      (receipts?.[index] &&
        receipts[index]!.coverage !== COVERAGE_STATES.UNKNOWN) ||
      chain[index]?.gyblos
    )
      return index;
  return length;
}

export interface TokenPoint {
  day: string;
  tokens: number | null;
  requests: number | null;
}

export const compact = (value: number) =>
  new Intl.NumberFormat('en-US', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value);

export function overviewActivity(dates: string[], source: Source) {
  const rows = new Map(source?.days.map((row) => [row.day, row]));
  const ordered = dates.map((day) => rows.get(day));
  const side = (mode: 'free' | 'paid') => {
    const published = ordered.flatMap((row) => row?.[mode] ?? []);
    if (!published.length && !ordered.some((row) => measured(row?.coverage)))
      return null;
    return {
      tokens: published.reduce(
        (sum, row) => sum + row.tokens.input + row.tokens.output,
        0,
      ),
      requests: published.reduce((sum, row) => sum + row.requests.headline, 0),
    };
  };
  const free = side('free');
  const paid = side('paid');
  const points = dates.map((day, index) => {
    const row = ordered[index];
    const sides = [row?.free, row?.paid].flatMap((value) => value ?? []);
    const known = sides.length > 0 || measured(row?.coverage);
    const input = known
      ? sides.reduce((sum, value) => sum + value.tokens.input, 0)
      : null;
    const output = known
      ? sides.reduce((sum, value) => sum + value.tokens.output, 0)
      : null;
    return {
      day,
      input,
      output,
      requests: known
        ? sides.reduce((sum, value) => sum + value.requests.headline, 0)
        : null,
      tokens: input === null || output === null ? null : input + output,
    };
  });
  return {
    free,
    paid,
    points,
    tokens: free || paid ? (free?.tokens ?? 0) + (paid?.tokens ?? 0) : null,
    requests:
      free || paid ? (free?.requests ?? 0) + (paid?.requests ?? 0) : null,
    daysObserved: points.filter((point) => point.tokens !== null).length,
  };
}

export function observedBaseline(
  baseline: number | null,
  observedDays: number,
  currentVersion: number | null,
  previousVersion: number | null,
) {
  return baseline !== null &&
    baseline > 0 &&
    observedDays > 0 &&
    currentVersion !== null &&
    currentVersion === previousVersion
    ? baseline
    : null;
}
