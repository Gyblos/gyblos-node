import type { CompleteDays } from './collector';
import type {
  BuyerCount,
  Decode,
  NetworkBuyers,
  NetworkDay,
  Totals,
  WindowDay,
} from './collector-shape';
import {
  ALL_TIME,
  COVERAGE_NOTES,
  COVERAGE_STATES,
  DISPLAY,
  type BucketUnit,
  type CoverageState,
} from './constants';
import {
  count,
  latencyMs,
  percent,
  perTokenText,
  tokensPerSecond,
  type ZoneFormat,
} from './format';
import { mergedLatency, type Latency } from './latency';
import { measured } from './overview-activity';
import { previousRange, type RangeDays } from './range';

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
    total: mergedLatency(
      sections.map((totals) => totals?.sellerLatency.total),
      DISPLAY.median,
    ),
  };
}
export type SideFigures = ReturnType<typeof sideFigures>;

export const rateText = (rate: number | null) =>
  rate === null ? '—' : percent(rate);
export const countText = count;
export const latencyText = latencyMs;

const demandOf = (day: WindowDay | NetworkDay) =>
  'demand' in day ? day.demand : [];

export function summarizeUsage(snapshot: {
  days: readonly (WindowDay | NetworkDay)[];
}) {
  const active = snapshot.days.filter(
    (day) =>
      day.free ||
      day.paid ||
      ('observed' in day && day.observed) ||
      demandOf(day).length,
  );
  const demand = new Map<string, number>();
  for (const day of active)
    for (const model of demandOf(day))
      demand.set(
        model.modelId,
        (demand.get(model.modelId) ?? 0) + model.requests,
      );
  const series = dailyRequests(snapshot.days);
  const summarizeSide = (side: 'free' | 'paid') => {
    const totals = sideFigures(active.map((day) => day[side]));
    const requests = observedSum(series.map((row) => row[side]));
    return {
      ...totals,
      requests,
      outputTokens: requests === null ? null : totals.outputTokens,
    };
  };
  const authorized = snapshot.days.flatMap((day) =>
    day.paid?.authorizedAtomic != null
      ? [BigInt(day.paid.authorizedAtomic)]
      : !day.paid && measured(day.coverage)
        ? [0n]
        : [],
  );
  return {
    active,
    free: summarizeSide('free'),
    paid: summarizeSide('paid'),
    authorized: authorized.length
      ? authorized.reduce((sum, value) => sum + value)
      : null,
    unserved: [...demand.values()].reduce((sum, value) => sum + value, 0),
    demand: [...demand].sort((left, right) => right[1] - left[1]),
  };
}

// The share of the day's routed executions that went through a relay.
export function relayText(day: NetworkDay): string {
  const routes = day.observed?.routes;
  const routed = routes ? routes.direct + routes.relay + routes.unknown : 0;
  return routes && routed ? percent(routes.relay / routed) : '—';
}

export function unservedTotal(days: readonly NetworkDay[]): number | null {
  const totals = days.flatMap((day) =>
    day.demandTotal == null ? [] : [day.demandTotal],
  );
  return totals.length ? totals.reduce((sum, value) => sum + value, 0) : null;
}

function measuredDemand(days: readonly NetworkDay[]): number | null {
  if (!days.length) return null;
  let total = 0;
  for (const day of days) {
    if (day.coverage !== COVERAGE_STATES.FINAL || day.demandTotal == null)
      return null;
    total += day.demandTotal;
  }
  return total;
}

export function unservedBaseline(
  current: CompleteDays,
  previous: CompleteDays | null,
) {
  if (!previous || current.error || previous.error) return null;
  if (!current.version || current.version !== previous.version) return null;
  const now = measuredDemand(current.days);
  const then = measuredDemand(previous.days);
  return now !== null && then !== null && then > 0
    ? { current: now, previous: then }
    : null;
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

export function withNotes<T extends { coverage: CoverageState | null }>(
  rows: readonly T[],
  slots: readonly { note?: string }[],
): (T & { note?: string })[] {
  return rows.map((row, index) => {
    const note = bucketNote(row.coverage, slots[index]?.note);
    return note ? { ...row, note } : row;
  });
}

export function dailyRequests(
  days: readonly {
    day: string;
    free: Section;
    paid: Section;
    coverage?: CoverageState | null;
    note?: string;
  }[],
  dates = days.map((row) => row.day),
) {
  const rows = new Map(days.map((row) => [row.day, row]));
  return dates.map((day) => {
    const row = rows.get(day);
    const empty = measured(row?.coverage) ? 0 : null;
    const note =
      row?.note ?? (row?.coverage ? COVERAGE_NOTES[row.coverage] : undefined);
    return {
      ...(note ? { note } : {}),
      day,
      free: row?.free?.requests.headline ?? empty,
      paid: row?.paid?.requests.headline ?? empty,
    };
  });
}

export function observedSum(values: readonly (number | null)[]) {
  const observed = values.filter((value) => value !== null);
  return observed.length
    ? observed.reduce((sum, value) => sum + value, 0)
    : null;
}

// The Usage title's note: the comparison is named only when the span before the range could be read.
export function usageMeta(
  days: RangeDays,
  aggregatedAt: number | null,
  compared: boolean,
  format: ZoneFormat,
): string {
  if (!aggregatedAt) return 'no data yet';
  const updated = `updated ${format.zoned(aggregatedAt)}`;
  return compared && days !== ALL_TIME
    ? `vs ${previousRange(days)}, ${updated}`
    : updated;
}

export const buyersText = (side: BuyerCount | null) =>
  !side
    ? '—'
    : side.withheld
      ? `< ${DISPLAY.minPublicBuyers}`
      : count(side.buyers ?? 0);

export const newBuyersText = (buyers: NetworkBuyers | null, days: RangeDays) =>
  buyers && days !== ALL_TIME
    ? `New in the ${days === 1 ? 'last complete UTC day' : `last ${days} complete UTC days`}: ${buyersText(buyers.free.newInRange)} free · ${buyersText(buyers.paid.newInRange)} paid`
    : undefined;

export const completeDaysText = (days: RangeDays) =>
  days === ALL_TIME
    ? 'Complete UTC days'
    : days === 1
      ? 'Last complete UTC day'
      : `Last ${days} complete UTC days`;

export const barsText = (bars: number, unit: BucketUnit) =>
  `${bars} bar${bars === 1 ? '' : 's'}, one per ${unit}`;

export const periodColumn = (unit: BucketUnit, zone?: string) =>
  `${unit.charAt(0).toUpperCase()}${unit.slice(1)}${zone ? ` (${zone})` : ''}`;

export function firstTokenPair(
  side: { sellerLatency: { firstToken: Latency } } | null,
): string {
  if (!side) return '—';
  const { firstToken } = side.sellerLatency;
  return `${latencyMs(mergedLatency([firstToken], DISPLAY.median))} / ${latencyMs(mergedLatency([firstToken], DISPLAY.p95))}`;
}
export function firstTextPair(
  side: { firstText: Latency | null } | null,
): string {
  const first = side?.firstText;
  if (!first) return '—';
  return `${latencyMs(mergedLatency([first], DISPLAY.median))} / ${latencyMs(mergedLatency([first], DISPLAY.p95))}`;
}
export function tokenTimePair(side: { decode: Decode | null } | null): string {
  const decode = side?.decode;
  if (!decode) return '—';
  const { tpot } = decode;
  return `${perTokenText(tpot.p50Ms, tpot.lastMs)} / ${perTokenText(tpot.p95Ms, tpot.lastMs)}`;
}
export function tokensPerSecondPair(
  side: { decode: Decode | null } | null,
): string {
  const decode = side?.decode;
  if (!decode) return '—';
  const { tokensPerSecond: speed } = decode;
  return `${tokensPerSecond(speed.p50Min)} / ${tokensPerSecond(speed.p5Min)}`;
}
