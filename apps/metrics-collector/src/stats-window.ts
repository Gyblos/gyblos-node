import { AGGREGATES, COVERAGE_STATES, type CoverageState } from './constants';
import { dayBounds } from './days';
import {
  decodeOf,
  envelope,
  fromTotals,
  groupBy,
  modelEntries,
  probeEntries,
  sellerSideOf,
  type DecodeSide,
  type ModelEntry,
  type ProbeEntry,
  type SellerSide,
} from './stats';
import { captureStartDay } from './stats-coverage';
import { bySide, type FreeSection, type PaidSection } from './stats-shape';
import type { StatsReader, TotalsRow, WindowCoverageRows } from './stats-store';
import {
  bucketsOf,
  daysOverlapping,
  type Bucket,
  type StatsWindow,
} from './windows';

export interface WindowEnvelope extends Bucket {
  range?: typeof AGGREGATES.allTimeRange;
  formulaVersion: number | null;
  aggregatedAt: number | null;
}
export interface TotalsBucket extends Bucket {
  coverage: CoverageState;
  free: FreeSection | null;
  paid: PaidSection | null;
}
type Sellers = { sellers: number };
export interface NetworkWindowStats extends WindowEnvelope {
  historyStart: number | null;
  buckets: TotalsBucket[];
}
export interface ModelWindowStats extends WindowEnvelope {
  models: ModelEntry<Sellers & DecodeSide, Sellers & DecodeSide>[];
}
export interface SellerWindowStats extends WindowEnvelope {
  historyStart: number | null;
  nodeId: string;
  buckets: TotalsBucket[];
  models: ModelEntry<SellerSide, SellerSide>[];
  probe: ProbeEntry[];
}

export const windowBounds = (window: StatsWindow) => ({
  start: window.start,
  end: window.end,
  ...(window.all ? { range: AGGREGATES.allTimeRange } : {}),
});

export function historyStart(rows: WindowCoverageRows): number | null {
  const first = captureStartDay(rows.receiptStart, rows.eventStart);
  return first === null ? null : (dayBounds(first)?.start ?? null);
}

export function bucketCoverage(
  rows: WindowCoverageRows,
  bucket: Bucket,
  now: number,
): CoverageState {
  const captured = historyStart(rows);
  if (captured === null || bucket.end <= captured)
    return COVERAGE_STATES.UNKNOWN;
  const days = daysOverlapping({
    start: Math.max(bucket.start, captured),
    end: bucket.end,
  });
  const dirty = new Set(rows.pending.map((row) => row.day));
  const cutoffs = new Map(rows.days.map((row) => [row.day, row.cutoff]));
  const stale = days.some((day) => {
    const needed = Math.min(bucket.end, day.end);
    const counted = Math.max(
      cutoffs.get(day.day) ?? -Infinity,
      rows.scannedAt ?? -Infinity,
    );
    return dirty.has(day.day) || (needed <= now && counted < needed);
  });
  if (stale) return COVERAGE_STATES.PENDING;
  return bucket.end > now ? COVERAGE_STATES.PARTIAL : COVERAGE_STATES.FINAL;
}

function totalsBuckets(
  window: StatsWindow,
  rows: readonly (TotalsRow & { bucket: number })[],
  coverage: WindowCoverageRows,
  now: number,
): TotalsBucket[] {
  const byBucket = groupBy(rows, (row) => String(row.bucket));
  return bucketsOf(window).map((bucket, index) => ({
    ...bucket,
    coverage: bucketCoverage(coverage, bucket, now),
    ...bySide(byBucket.get(String(index)) ?? [], () => ({})),
  }));
}

export async function networkWindowStats(
  reader: StatsReader,
  window: StatsWindow,
  now: number,
): Promise<NetworkWindowStats> {
  const { totals, coverage } = await reader.networkWindow(window);
  return {
    ...envelope(windowBounds(window), totals.map(fromTotals)),
    historyStart: historyStart(coverage),
    buckets: totalsBuckets(window, totals, coverage, now),
  };
}

export async function modelWindowStats(
  reader: StatsReader,
  window: StatsWindow,
): Promise<ModelWindowStats> {
  const { models: rows, decode } = await reader.modelsWindow(window);
  const decodeFor = decodeOf(decode);
  return {
    ...envelope(windowBounds(window), rows.map(fromTotals)),
    models: modelEntries(rows, (row) => ({
      sellers: row.sellers,
      decode: decodeFor(row),
    })),
  };
}

export async function sellerWindowStats(
  reader: StatsReader,
  nodeId: string,
  window: StatsWindow,
  now: number,
): Promise<SellerWindowStats> {
  const { totals, models, decode, firstText, probe, coverage } =
    await reader.sellerWindow(nodeId, window);
  return {
    nodeId,
    ...envelope(windowBounds(window), [...totals, ...models].map(fromTotals)),
    historyStart: historyStart(coverage),
    buckets: totalsBuckets(window, totals, coverage, now),
    models: modelEntries(models, sellerSideOf(decode, firstText)),
    probe: probeEntries(probe),
  };
}
