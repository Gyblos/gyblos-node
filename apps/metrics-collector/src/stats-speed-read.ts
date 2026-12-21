import { and, eq, gte, lt, type SQL } from 'drizzle-orm';

import { AGGREGATES } from './constants';
import type { CollectorDatabase } from './d1-client';
import { dayBounds, type DayRange } from './days';
import { aggSellerSpeedHourly } from './schema';
import { histogramSum } from './sql-primitives';

const speed = aggSellerSpeedHourly;

export function speedInDays(range: DayRange) {
  const from = dayBounds(range.from)!;
  const to = dayBounds(range.to)!;
  return and(
    gte(speed.hour, from.start / AGGREGATES.hourMs),
    lt(speed.hour, to.end / AGGREGATES.hourMs),
  );
}

export function decodeRows(orm: CollectorDatabase, condition: SQL | undefined) {
  return orm
    .select({
      modelId: speed.modelId,
      variant: speed.variant,
      quantization: speed.quantization,
      paid: speed.paid,
      tpotHist: histogramSum(speed.tpotHist, AGGREGATES.tpotBucketsMs),
      tokensPerSecondHist: histogramSum(
        speed.tokensPerSecondHist,
        AGGREGATES.tokensPerSecondBuckets,
      ),
    })
    .from(speed)
    .where(condition)
    .groupBy(speed.modelId, speed.variant, speed.quantization, speed.paid);
}

export function decodeModels(orm: CollectorDatabase, range: DayRange) {
  return decodeRows(orm, speedInDays(range));
}

export function decodeSeller(
  orm: CollectorDatabase,
  nodeId: string,
  range: DayRange,
) {
  return decodeRows(
    orm,
    and(eq(speed.sellerNodeId, nodeId), speedInDays(range)),
  );
}
