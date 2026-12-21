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

export function formatReport(report: Report): string {
  const { milestones, coverage } = report;
  const weekHeaders = [
    'Week',
    'New accounts',
    'New nodes',
    'New paying wallets',
    'Active accounts',
    'Active nodes',
    'Active sellers',
  ];
  const cohortHeaders = [
    'Cohort',
    'Size',
    ...Array.from(
      { length: GROWTH_REPORT.cohortWeeks + 1 },
      (_, week) => `W${week}`,
    ),
  ];
  const weeks =
    report.weeks.length === 0
      ? 'No activity in the data.'
      : table(weekHeaders, weekRows(report.weeks));
  return [
    `Growth report. Last complete ISO week (UTC): ${isoWeekLabel(report.reportWeek)}.`,
    '',
    'Milestones (founder targets for 2027-01-31, not results)',
    table(
      ['Milestone', 'Now', 'Target'],
      [
        [
          'Developers who tried Gyblos',
          `${milestones.developers.accounts} accounts`,
          target(GROWTH_TARGETS.developers),
        ],
        [
          'Buyer nodes (labelled as nodes)',
          `${milestones.developers.nodes} nodes`,
          'reported separately',
        ],
        [
          'Paying buyers',
          `${milestones.payingWallets} wallets`,
          target(GROWTH_TARGETS.payingBuyers),
        ],
        [
          'Weekly users',
          `${milestones.weeklyUsers.accounts} accounts (${milestones.weeklyUsers.nodes} nodes)`,
          target(GROWTH_TARGETS.weeklyUsers),
        ],
        [
          'Independent sellers',
          String(milestones.independentSellers),
          target(GROWTH_TARGETS.independentSellers),
        ],
        ['Measurable differentiation', 'part 2', 'one claim'],
      ],
    ),
    'Account counts take completed answers only through live links; free uses count without a link. A link lapses 30 days after its last sign-in or refresh, so account counts from completed answers can fall between runs. Node and paying-wallet counts come from receipts and do not depend on links.',
    '',
    'Weekly',
    weeks,
    '',
    'Account cohorts by first-use week (share still active)',
    table(cohortHeaders, cohortRows(report.accountCohorts)),
    '',
    'Node cohorts by first-use week (share still active)',
    table(cohortHeaders, cohortRows(report.nodeCohorts)),
    '',
    'Coverage of the buyer-session link',
    `Active nodes: ${coverage.activeNodes}; with a current link: ${coverage.nodesWithLink}.`,
    `Accounts: ${coverage.accounts}; with a current link: ${coverage.accountsWithLink}.`,
    '',
  ].join('\n');
}
