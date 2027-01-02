import type { BaselinePathReport, Spread } from './report';

const UNKNOWN = 'unknown';

const cell = ({ n, p50, p95, min, max }: Spread) =>
  p50 === null
    ? UNKNOWN
    : `${p50} (${min} to ${max}${p95 === null ? '' : `, p95 ${p95}`}, n=${n})`;

const row = (cells: readonly (string | number)[]) => `| ${cells.join(' | ')} |`;

function table(
  head: readonly string[],
  rows: readonly (readonly (string | number)[])[],
) {
  return [row(head), row(head.map(() => '---')), ...rows.map(row)].join('\n');
}

export function baselineTable(reports: readonly BaselinePathReport[]) {
  const summary = table(
    [
      'Path',
      'Answers',
      'First text ms',
      'Over free ms',
      'Total ms',
      'Settled after ms',
      'Chain reads',
      'Reads inside the request',
      'Transactions',
      'Charge (atomic)',
    ],
    reports.map((report) => [
      report.path,
      Object.entries(report.outcomes)
        .map(([outcome, count]) => `${count} ${outcome}`)
        .join(', ') || '0',
      cell(report.firstTextMs),
      cell(report.overFreeMs),
      cell(report.totalMs),
      cell(report.settledMs),
      report.chainReads.p50 ?? UNKNOWN,
      report.timedReads.p50 ?? UNKNOWN,
      report.transactions.p50 ?? UNKNOWN,
      report.approvedAtomic.join(', ') || UNKNOWN,
    ]),
  );
  const waterfall = table(
    ['Path', 'Segment', 'ms', 'Over free ms'],
    reports.flatMap((report) =>
      report.segments.map(({ segment, ms, overFreeMs }) => [
        report.path,
        segment,
        cell(ms),
        cell(overFreeMs),
      ]),
    ),
  );
  const phases = table(
    ['Path', 'Buyer phase', 'ms', 'Count'],
    reports.flatMap((report) =>
      report.phases.map(({ phase, ms, count }) => [
        report.path,
        phase,
        cell(ms),
        count ?? UNKNOWN,
      ]),
    ),
  );
  return [
    summary,
    'Critical path, one clock, no overlap:',
    waterfall,
    'Buyer phases, which overlap and must not be added:',
    phases,
  ].join('\n\n');
}
