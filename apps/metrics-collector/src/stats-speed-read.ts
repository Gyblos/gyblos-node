import { and, eq, gte, lte, sql, type SQL } from 'drizzle-orm';

import { AGGREGATES } from './constants';
import type { CollectorDatabase } from './d1-client';
import type { DayRange } from './days';
import {
  aggProbeDaily,
  aggProbeHourly,
  aggSellerFirstTextDaily,
  aggSellerFirstTextHourly,
  aggSellerSpeedDaily,
  aggSellerSpeedHourly,
} from './schema';
import { histogramSum } from './sql-primitives';
import type {
  DecodeRow,
  FirstTextRow,
  ModelIdentity,
  ProbeRow,
} from './stats-store';

type SpeedTable = typeof aggSellerSpeedDaily | typeof aggSellerSpeedHourly;
type FirstTextTable =
  typeof aggSellerFirstTextDaily | typeof aggSellerFirstTextHourly;

export function decodeRows<T extends SpeedTable>(
  orm: CollectorDatabase,
  table: T,
  condition: SQL | undefined,
) {
  return orm
    .select({
      modelId: table.modelId,
      variant: table.variant,
      quantization: table.quantization,
      paid: table.paid,
      tpotHist: histogramSum(table.tpotHist, AGGREGATES.tpotBucketsMs),
      tokensPerSecondHist: histogramSum(
        table.tokensPerSecondHist,
        AGGREGATES.tokensPerSecondBuckets,
      ),
    })
    .from(table)
    .where(condition)
    .groupBy(table.modelId, table.variant, table.quantization, table.paid);
}

export function decodeModels(
  orm: CollectorDatabase,
  range: DayRange,
  exact?: ModelIdentity,
) {
  const speed = aggSellerSpeedDaily;
  const days = and(gte(speed.day, range.from), lte(speed.day, range.to));
  const model =
    exact &&
    and(
      eq(speed.modelId, exact.modelId),
      eq(speed.variant, exact.variant ?? ''),
      eq(speed.quantization, exact.quantization ?? ''),
    );
  return decodeRows(orm, speed, and(days, model));
}

function decodeSeller(orm: CollectorDatabase, nodeId: string, range: DayRange) {
  const speed = aggSellerSpeedDaily;
  return decodeRows(
    orm,
    speed,
    and(
      eq(speed.sellerNodeId, nodeId),
      gte(speed.day, range.from),
      lte(speed.day, range.to),
    ),
  );
}

export function firstTextRows<T extends FirstTextTable>(
  orm: CollectorDatabase,
  table: T,
  condition: SQL | undefined,
) {
  return orm
    .select({
      modelId: table.modelId,
      variant: table.variant,
      quantization: table.quantization,
      paid: table.paid,
      firstTextHist: histogramSum(table.firstTextHist),
    })
    .from(table)
    .where(condition)
    .groupBy(table.modelId, table.variant, table.quantization, table.paid);
}

export function probeRows<
  T extends typeof aggProbeDaily | typeof aggProbeHourly,
>(orm: CollectorDatabase, table: T, condition: SQL | undefined) {
  return orm
    .select({
      modelId: table.modelId,
      variant: table.variant,
      quantization: table.quantization,
      completed: sql<number>`sum(${table.completed})`,
      failed: sql<number>`sum(${table.failed})`,
      firstTextHist: histogramSum(table.firstTextHist),
      tpotHist: histogramSum(table.tpotHist, AGGREGATES.tpotBucketsMs),
      tokensPerSecondHist: histogramSum(
        table.tokensPerSecondHist,
        AGGREGATES.tokensPerSecondBuckets,
      ),
    })
    .from(table)
    .where(condition)
    .groupBy(table.modelId, table.variant, table.quantization)
    .orderBy(table.modelId, table.variant, table.quantization);
}

export function sellerTimings(
  orm: CollectorDatabase,
  nodeId: string,
  range: DayRange,
) {
  const first = aggSellerFirstTextDaily;
  return [
    decodeSeller(orm, nodeId, range),
    firstTextRows(
      orm,
      first,
      and(
        eq(first.sellerNodeId, nodeId),
        gte(first.day, range.from),
        lte(first.day, range.to),
      ),
    ),
    probeRows(
      orm,
      aggProbeDaily,
      and(
        eq(aggProbeDaily.sellerNodeId, nodeId),
        range.range === AGGREGATES.allTimeRange
          ? undefined
          : gte(aggProbeDaily.day, range.from),
        lte(aggProbeDaily.day, range.to),
      ),
    ),
  ] as const;
}

export const timingsOf = ([decode, firstText, probe]: readonly [
  DecodeRow[],
  FirstTextRow[],
  ProbeRow[],
]) => ({ decode, firstText, probe });
