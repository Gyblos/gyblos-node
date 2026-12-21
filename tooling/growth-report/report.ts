import { GROWTH_REPORT, GROWTH_TARGETS } from './constants';
import type { CohortRow, Report, WeekRow } from './metrics';
import { isoWeekLabel } from './weeks';

const target = (range: { min: number; max: number | null }) =>
  range.max === null ? `≥${range.min}` : `${range.min}–${range.max}`;

function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((header, column) =>
    Math.max(header.length, ...rows.map((row) => (row[column] ?? '').length)),
  );
  const line = (cells: string[]) =>
    cells
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join('  ')
      .trimEnd();
  return [line(headers), ...rows.map(line)].join('\n');
}

function weekRows(weeks: WeekRow[]): string[][] {
  return weeks.map((row) => [
    isoWeekLabel(row.week),
    String(row.newAccounts),
    String(row.newNodes),
    String(row.newPayingWallets),
    String(row.activeAccounts),
    String(row.activeNodes),
    String(row.activeSellers),
  ]);
}

function cohortRows(cohorts: CohortRow[]): string[][] {
  return cohorts.map((row) => [
    isoWeekLabel(row.cohort),
    String(row.size),
    ...row.retained.map((count) =>
      count === null || row.size === 0
        ? '–'
        : `${Math.round((count / row.size) * GROWTH_REPORT.percentScale)}%`,
    ),
  ]);
}

export function formatReport(_report: Report): string {
  throw new Error('not implemented');
}
