import { and, eq, gt, isNotNull, lt, sql } from 'drizzle-orm';

import { blank, completedHeadline, versionFields } from './aggregate-sql';
import { AGGREGATES } from './constants';
import type { CollectorDatabase } from './d1-client';
import type { DayBounds } from './days';
import { aggSellerSpeedDaily, aggSellerSpeedHourly, receipts } from './schema';
import { histogram, inRange, number, ordered } from './sql-primitives';

const decodable = and(
  completedHeadline,
  eq(receipts.streaming, 1),
  isNotNull(receipts.firstTokenMs),
  lt(receipts.firstTokenMs, receipts.totalMs),
  gt(receipts.outputTokens, 1),
);
const decodeMs = sql<number>`cast(${receipts.totalMs} - ${receipts.firstTokenMs} as real)`;
const msPerToken = sql<number>`${decodeMs} / (${receipts.outputTokens} - 1)`;
const tokensPerSecond = sql<number>`${number(AGGREGATES.msPerSecond)} * (${receipts.outputTokens} - 1) / ${decodeMs}`;

export function hoursOf(bounds: DayBounds) {
  return {
    start: bounds.start / AGGREGATES.hourMs,
    end: bounds.end / AGGREGATES.hourMs,
  };
}

export function speedRollup(
  database: CollectorDatabase,
  bounds: DayBounds,
  now: number,
) {
  return [
    ...hourlyRollup(database, bounds, now),
    ...dailyRollup(database, bounds, now),
  ];
}

function dailyRollup(
  database: CollectorDatabase,
  bounds: DayBounds,
  now: number,
) {
  const where = and(inRange(receipts.sellerReceivedAt, bounds), decodable);
  return [
    database
      .delete(aggSellerSpeedDaily)
      .where(eq(aggSellerSpeedDaily.day, bounds.day)),
    database.insert(aggSellerSpeedDaily).select(
      database
        .select(
          ordered(aggSellerSpeedDaily, {
            day: sql<string>`${bounds.day}`,
            sellerNodeId: receipts.sellerNodeId,
            modelId: receipts.modelId,
            variant: blank(receipts.variant),
            quantization: blank(receipts.quantization),
            paid: receipts.paid,
            tpotHist: histogram(msPerToken, AGGREGATES.tpotBucketsMs),
            tokensPerSecondHist: histogram(
              tokensPerSecond,
              AGGREGATES.tokensPerSecondBuckets,
            ),
            ...versionFields(now),
          }),
        )
        .from(receipts)
        .where(where)
        .groupBy(
          receipts.sellerNodeId,
          receipts.modelId,
          blank(receipts.variant),
          blank(receipts.quantization),
          receipts.paid,
        ),
    ),
  ];
}

function hourlyRollup(
  database: CollectorDatabase,
  bounds: DayBounds,
  now: number,
) {
  const hour = sql<number>`${receipts.sellerReceivedAt} / ${sql.raw(String(AGGREGATES.hourMs))}`;
  const where = and(inRange(receipts.sellerReceivedAt, bounds), decodable);
  return [
    database
      .delete(aggSellerSpeedHourly)
      .where(inRange(aggSellerSpeedHourly.hour, hoursOf(bounds))),
    database.insert(aggSellerSpeedHourly).select(
      database
        .select(
          ordered(aggSellerSpeedHourly, {
            hour,
            sellerNodeId: receipts.sellerNodeId,
            modelId: receipts.modelId,
            variant: blank(receipts.variant),
            quantization: blank(receipts.quantization),
            paid: receipts.paid,
            tpotHist: histogram(msPerToken, AGGREGATES.tpotBucketsMs),
            tokensPerSecondHist: histogram(
              tokensPerSecond,
              AGGREGATES.tokensPerSecondBuckets,
            ),
            ...versionFields(now),
          }),
        )
        .from(receipts)
        .where(where)
        .groupBy(
          hour,
          receipts.sellerNodeId,
          receipts.modelId,
          blank(receipts.variant),
          blank(receipts.quantization),
          receipts.paid,
        ),
    ),
  ];
}
