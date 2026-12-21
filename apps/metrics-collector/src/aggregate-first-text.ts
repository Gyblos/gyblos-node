import { eq, sql } from 'drizzle-orm';

import {
  blank,
  firstTextEvents,
  firstTextMs,
  observationJoin,
  receiptOfObservation,
  versionFields,
} from './aggregate-sql';
import { AGGREGATES } from './constants';
import type { CollectorDatabase } from './d1-client';
import type { DayBounds } from './days';
import {
  aggSellerFirstTextDaily,
  aggSellerFirstTextHourly,
  envelopes,
  observations,
  receipts,
} from './schema';
import {
  histogram,
  histogramSum,
  inRange,
  number,
  ordered,
} from './sql-primitives';

function perReceipt(database: CollectorDatabase, bounds: DayBounds) {
  return database
    .select({
      hour: sql<number>`${receipts.sellerReceivedAt} / ${number(AGGREGATES.hourMs)}`.as(
        'hour',
      ),
      sellerNodeId: receipts.sellerNodeId,
      modelId: receipts.modelId,
      variant: blank(receipts.variant).as('variant'),
      quantization: blank(receipts.quantization).as('quantization'),
      paid: receipts.paid,
      firstTextMs: firstTextMs.as('first_text_ms'),
    })
    .from(receipts)
    .innerJoin(observations, receiptOfObservation)
    .innerJoin(envelopes, observationJoin)
    .where(
      sql`${inRange(receipts.sellerReceivedAt, bounds)} and ${firstTextEvents}`,
    )
    .groupBy(receipts.receiptKey)
    .as('sample');
}

export function firstTextRollup(
  database: CollectorDatabase,
  bounds: DayBounds,
  now: number,
) {
  const sample = perReceipt(database, bounds);
  const hourly = aggSellerFirstTextHourly;
  const hours = {
    start: bounds.start / AGGREGATES.hourMs,
    end: bounds.end / AGGREGATES.hourMs,
  };
  return [
    database.delete(hourly).where(inRange(hourly.hour, hours)),
    database.insert(hourly).select(
      database
        .select(
          ordered(hourly, {
            hour: sample.hour,
            sellerNodeId: sample.sellerNodeId,
            modelId: sample.modelId,
            variant: sample.variant,
            quantization: sample.quantization,
            paid: sample.paid,
            firstTextHist: histogram(sql`${sample.firstTextMs}`),
            ...versionFields(now),
          }),
        )
        .from(sample)
        .groupBy(
          sql`${sample.hour}`,
          sample.sellerNodeId,
          sample.modelId,
          sql`${sample.variant}`,
          sql`${sample.quantization}`,
          sample.paid,
        ),
    ),
    database
      .delete(aggSellerFirstTextDaily)
      .where(eq(aggSellerFirstTextDaily.day, bounds.day)),
    database.insert(aggSellerFirstTextDaily).select(
      database
        .select(
          ordered(aggSellerFirstTextDaily, {
            day: sql<string>`${bounds.day}`,
            sellerNodeId: hourly.sellerNodeId,
            modelId: hourly.modelId,
            variant: hourly.variant,
            quantization: hourly.quantization,
            paid: hourly.paid,
            firstTextHist: histogramSum(hourly.firstTextHist),
            ...versionFields(now),
          }),
        )
        .from(hourly)
        .where(inRange(hourly.hour, hours))
        .groupBy(
          hourly.sellerNodeId,
          hourly.modelId,
          hourly.variant,
          hourly.quantization,
          hourly.paid,
        ),
    ),
  ];
}
