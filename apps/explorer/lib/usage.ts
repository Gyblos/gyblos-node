import type {
  NetworkDay,
  PaymentSide,
  Totals,
  WindowDay,
} from './collector-shape';
import {
  COVERAGE_NOTES,
  COVERAGE_STATES,
  DISPLAY,
  type CoverageState,
} from './constants';
import { mergedLatency } from './latency';
import { measured } from './overview-activity';

type Section = Totals | null | undefined;
// Requests that ended in success or failure; cancellations are not failures and stay out.
const decided = (totals: Totals) =>
  totals.outcomes.completed + totals.outcomes.failed;

// completed / (completed + failed) over the given sections of one side, as in the Models table.
export function successRate(sections: Section[]): number | null {
  const done = sections.reduce(
    (sum, totals) => sum + (totals?.outcomes.completed ?? 0),
    0,
  );
  const all = sections.reduce(
    (sum, totals) => sum + (totals ? decided(totals) : 0),
    0,
  );
  return all ? done / all : null;
}

export function sideFigures(sections: Section[]) {
  return {
    requests: sections.reduce(
      (sum, totals) => sum + (totals?.requests.headline ?? 0),
      0,
    ),
    successRate: successRate(sections),
    tokens: sections.reduce(
      (sum, totals) =>
        sum + (totals ? totals.tokens.input + totals.tokens.output : 0),
      0,
    ),
    outputTokens: sections.reduce(
      (sum, totals) => sum + (totals?.tokens.output ?? 0),
      0,
    ),
    firstToken: mergedLatency(
      sections.map((totals) => totals?.sellerLatency.firstToken),
      DISPLAY.median,
    ),
  };
}

const demandOf = (day: WindowDay | NetworkDay) =>
  'demand' in day ? day.demand : [];

export function summarizeUsage(snapshot: {
  days: readonly (WindowDay | NetworkDay)[];
}) {
  const demand = new Map<string, number>();
  for (const day of snapshot.days)
    for (const model of demandOf(day))
      demand.set(
        model.modelId,
        (demand.get(model.modelId) ?? 0) + model.requests,
      );
  const series = dailyRequests(snapshot.days);
  const summarizeSide = (side: PaymentSide) => {
    const totals = sideFigures(snapshot.days.map((day) => day[side]));
    const requests = observedSum(series.map((row) => row[side]));
    return {
      ...totals,
      requests,
      outputTokens: requests === null ? null : totals.outputTokens,
    };
  };
  return {
    free: summarizeSide('free'),
    paid: summarizeSide('paid'),
    demand: [...demand].sort((left, right) => right[1] - left[1]),
  };
}

export function bucketNote(
  coverage: CoverageState | null,
  slotNote?: string,
): string | undefined {
  if (
    coverage === COVERAGE_STATES.PENDING ||
    coverage === COVERAGE_STATES.UNKNOWN
  )
    return COVERAGE_NOTES[coverage];
  return (
    slotNote ??
    (coverage === COVERAGE_STATES.PARTIAL
      ? COVERAGE_NOTES[COVERAGE_STATES.PARTIAL]
      : undefined)
  );
}

export function dailyRequests(
  days: readonly {
    day: string;
    free: Section;
    paid: Section;
    coverage?: CoverageState | null;
  }[],
  dates = days.map((row) => row.day),
) {
  const rows = new Map(days.map((row) => [row.day, row]));
  return dates.map((day) => {
    const row = rows.get(day);
    const empty = measured(row?.coverage) ? 0 : null;
    return {
      day,
      free: row?.free?.requests.headline ?? empty,
      paid: row?.paid?.requests.headline ?? empty,
    };
  });
}

export const requestsKnown = (
  days: readonly { coverage: CoverageState | null }[],
) => days.some((day) => measured(day.coverage));

export function observedSum(values: readonly (number | null)[]) {
  const observed = values.filter((value) => value !== null);
  return observed.length
    ? observed.reduce((sum, value) => sum + value, 0)
    : null;
}
