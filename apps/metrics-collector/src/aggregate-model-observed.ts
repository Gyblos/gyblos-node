// Owns the per-model observations rollup (migrations/0007): telemetry events joined to their headline
// receipt, one sample of each kind per receipt, then histograms per model and paid flag on the
// receipt's day. Formulas live in aggregate-sql.ts.
import { and, eq, sql } from 'drizzle-orm';

import {
  blank,
  modelObservedEvents,
  observationJoin,
  perReceiptObserved,
  receiptOfObservation,
  versionFields,
} from './aggregate-sql';
import { AGGREGATES } from './constants';
import type { CollectorDatabase } from './d1-client';
import type { DayBounds } from './days';
import {
  aggModelObservedDaily,
  envelopes,
  observations,
  receipts,
} from './schema';
import { COLLECTOR_RECEIPTS_BY_RECEIVED_INDEX } from './schema-indexes';
import { histogram, inRange, ordered } from './sql-primitives';

// Per model and paid flag, on the day of the receipt each event belongs to: first one sample of each
// kind per receipt, then the histograms over those samples.
export function modelObservedRollup(
  database: CollectorDatabase,
  bounds: DayBounds,
  now: number,
) {
  const receiptsByReceived = sql`${receipts} indexed by ${sql.identifier(
    COLLECTOR_RECEIPTS_BY_RECEIVED_INDEX,
  )}`;
  const sample = database
    .select({
      modelId: sql<string>`${receipts.modelId}`.as('model_id'),
      variant: blank(receipts.variant).as('variant'),
      quantization: blank(receipts.quantization).as('quantization'),
      paid: sql<number>`${receipts.paid}`.as('paid'),
      ...perReceiptObserved(),
    })
    .from(receiptsByReceived)
    .crossJoin(observations)
    .innerJoin(envelopes, observationJoin)
    .where(
      and(
        inRange(receipts.sellerReceivedAt, bounds),
        modelObservedEvents,
        receiptOfObservation,
      ),
    )
    .groupBy(receipts.receiptKey)
    .as('sample');
  const model = [
    sql`${sample.modelId}`,
    sql`${sample.variant}`,
    sql`${sample.quantization}`,
    sql`${sample.paid}`,
  ];
  return [
    database
      .delete(aggModelObservedDaily)
      .where(eq(aggModelObservedDaily.day, bounds.day)),
    database.insert(aggModelObservedDaily).select(
      database
        .select(
          ordered(aggModelObservedDaily, {
            day: sql<string>`${bounds.day}`,
            modelId: sample.modelId,
            variant: sample.variant,
            quantization: sample.quantization,
            paid: sample.paid,
            buyerFirstTokenHist: histogram(sql`${sample.firstTokenMs}`),
            engineTpsHist: histogram(
              sql`${sample.tokensPerSecond}`,
              AGGREGATES.tokensPerSecondBuckets,
            ),
            ...versionFields(now),
          }),
        )
        .from(sample)
        .groupBy(...model),
    ),
  ];
}
