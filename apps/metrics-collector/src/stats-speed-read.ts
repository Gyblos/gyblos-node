import { and, eq, gte, lte, type SQL } from 'drizzle-orm';

import { AGGREGATES } from './constants';
import type { CollectorDatabase } from './d1-client';
import type { DayRange } from './days';
import {
  aggSellerFirstTextDaily,
  aggSellerFirstTextHourly,
  aggSellerSpeedDaily,
  aggSellerSpeedHourly,
} from './schema';
import { histogramSum } from './sql-primitives';
import type { DecodeRow, FirstTextRow, ModelIdentity } from './stats-store';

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

export function decodeSeller(
  orm: CollectorDatabase,
  nodeId: string,
  range: DayRange,
) {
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

export function sellerSpeed(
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
  ] as const;
}

export const speedOf = ([decode, firstText]: readonly [
  DecodeRow[],
  FirstTextRow[],
]) => ({ decode, firstText });
