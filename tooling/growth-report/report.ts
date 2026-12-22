import { GROWTH_REPORT, GROWTH_TARGETS } from './constants';
import type { CohortRow, Report, WeekRow } from './metrics';
import type { PriceRow } from './prices';
import {
  ATOMIC_PER_USD,
  outputAtomicOf,
  USD_DECIMALS,
  type ReferencePrice,
} from './reference-prices';
import { isoWeekLabel } from './weeks';

const target = (range: { min: number; max: number | null }) =>
  range.max === null ? `≥${range.min}` : `${range.min}–${range.max}`;

const MISSING = '–';
const TENTHS_OF_PERCENT = 1_000n;
const TENTHS_PER_UNIT = 10n;

function usd(atomic: bigint): string {
  const whole = atomic / ATOMIC_PER_USD;
  const fraction = (atomic % ATOMIC_PER_USD)
    .toString()
    .padStart(USD_DECIMALS, '0')
    .replace(/0+$/, '');
  return `$${whole}.${fraction.padEnd(2, '0')}`;
}

function differenceOf(listed: bigint, reference: bigint): string {
  const tenths = ((listed - reference) * TENTHS_OF_PERCENT) / reference;
  const magnitude = tenths < 0n ? -tenths : tenths;
  const sign = tenths < 0n ? '-' : '+';
  return `${sign}${magnitude / TENTHS_PER_UNIT}.${magnitude % TENTHS_PER_UNIT}%`;
}

function referenceCell(reference: ReferencePrice | null): {
  text: string;
  atomic: bigint | null;
} {
  if (reference?.status !== 'matched')
    return { text: 'no reference', atomic: null };
  const atomic = outputAtomicOf(reference.outputUsdPerMtok);
  return { text: usd(atomic), atomic };
}

function paidCell(row: PriceRow): string {
  if (row.paidMedian !== null)
    return `${usd(row.paidMedian)} (${row.paidBuyers} buyers)`;
  if (row.paidBuyers === 0) return MISSING;
  return `suppressed (<${GROWTH_REPORT.paidPriceMinBuyers} buyers)`;
}

function priceTableRows(rows: PriceRow[]): string[][] {
  return rows.map((row) => {
    const reference = referenceCell(row.reference);
    const listed = row.listedMedian;
    return [
      row.modelId,
      String(row.listings),
      row.listedLowest === null ? MISSING : usd(row.listedLowest),
      listed === null ? MISSING : usd(listed),
      reference.text,
      listed === null || reference.atomic === null
        ? MISSING
        : differenceOf(listed, reference.atomic),
      paidCell(row),
    ];
  });
}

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

function priceLines(rows: PriceRow[]): string[] {
  return [
    'Prices by model (per 1M output tokens; buyer price, what a buyer pays; listed = active offers, paid = receipts in the last 4 ISO weeks)',
    table(
      [
        'Model',
        'Listings',
        'Listed lowest',
        'Listed median',
        'Reference (OpenRouter)',
        'Difference',
        'Paid median',
      ],
      priceTableRows(rows),
    ),
    `Paid medians need at least ${GROWTH_REPORT.paidPriceMinBuyers} distinct paying wallets; below that they are suppressed. A reference exists only for the same model and version. Verification share: ${GROWTH_REPORT.verificationShareStatus}.`,
    '',
  ];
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
        [
          'Measurable differentiation',
          `prices per model below; verification share ${GROWTH_REPORT.verificationShareStatus}`,
          'one claim',
        ],
      ],
    ),
    'Account counts take completed answers only through live links; free uses count without a link. A link lapses 30 days after its last sign-in or refresh, so account counts from completed answers can fall between runs. Node counts come from receipts. Paying wallets exclude grant nodes and nodes currently linked to a grantee.',
    '',
    ...priceLines(report.prices),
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
