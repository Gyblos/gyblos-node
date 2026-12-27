import { and, eq, gte, isNotNull, sql, type SQL } from 'drizzle-orm';

import { TELEMETRY_EVENTS } from '@gyblos/protocol/telemetry';

import { hoursOf } from './aggregate-speed';
import { versionFields } from './aggregate-sql';
import { AGGREGATES } from './constants';
import type { CollectorDatabase } from './d1-client';
import type { DayBounds } from './days';
import {
  aggDirtyDays,
  aggProbeDaily,
  aggProbeHourly,
  probeObservations,
} from './schema';
import {
  count,
  dayOf,
  histogram,
  histogramSum,
  inRange,
  jsonField,
  literal,
  number,
  ordered,
} from './sql-primitives';

const json = (path: string) => jsonField(probeObservations.recordJson, path);
const ofType = (type: string) =>
  sql`${probeObservations.type} = ${literal(type)}`;
const streamed = (condition: SQL) =>
  sql`${condition} and ${json('streaming')} = 1`;
const completedEvent = ofType(TELEMETRY_EVENTS.COMPLETED);
const terminal = sql`${probeObservations.type} in (${literal(TELEMETRY_EVENTS.COMPLETED)}, ${literal(TELEMETRY_EVENTS.FAILED)})`;

function perRequest(database: CollectorDatabase, bounds: DayBounds) {
  const variant = sql<string>`coalesce(${json('selection.variant')}, '')`;
  const quantization = sql<string>`coalesce(${json('selection.quantization')}, '')`;
  return database
    .select({
      hour: sql<number>`max(${probeObservations.at}) / ${number(AGGREGATES.hourMs)}`.as(
        'hour',
      ),
      sellerNodeId: probeObservations.sellerNodeId,
      modelId: probeObservations.modelId,
      variant: variant.as('variant'),
      quantization: quantization.as('quantization'),
      ended: sql<number>`max(${terminal})`.as('ended'),
      completed: sql<number>`max(${completedEvent})`.as('completed'),
      firstTextMs:
        sql<number>`min(case when ${streamed(terminal)} then ${json('firstTextMs')} end)`.as(
          'first_text_ms',
        ),
      firstTokenMs:
        sql<number>`min(case when ${streamed(ofType(TELEMETRY_EVENTS.FIRST_TOKEN))} then ${json('firstTokenMs')} end)`.as(
          'first_token_ms',
        ),
      totalMs:
        sql<number>`min(case when ${streamed(completedEvent)} then ${json('totalMs')} end)`.as(
          'total_ms',
        ),
      outputTokens:
        sql<number>`min(case when ${completedEvent} then ${json('usage.outputTokens')} end)`.as(
          'output_tokens',
        ),
    })
    .from(probeObservations)
    .where(
      and(
        inRange(probeObservations.at, bounds),
        isNotNull(probeObservations.requestId),
        isNotNull(probeObservations.sellerNodeId),
        sql`(${terminal} or ${ofType(TELEMETRY_EVENTS.FIRST_TOKEN)})`,
      ),
    )
    .groupBy(
      probeObservations.requestId,
      probeObservations.sellerNodeId,
      probeObservations.modelId,
      variant,
      quantization,
    )
    .as('probe_request');
}

export function probeRollup(
  database: CollectorDatabase,
  bounds: DayBounds,
  now: number,
) {
  const sample = perRequest(database, bounds);
  const decodable = sql`${sample.completed} = 1 and ${sample.firstTokenMs} < ${sample.totalMs} and ${sample.outputTokens} > 1`;
  const decodeMs = sql`cast(${sample.totalMs} - ${sample.firstTokenMs} as real)`;
  const hourly = aggProbeHourly;
  const hours = hoursOf(bounds);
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
            completed: count(sql`${sample.completed} = 1`),
            failed: sql<number>`count(*) - ${count(sql`${sample.completed} = 1`)}`,
            firstTextHist: histogram(sql`${sample.firstTextMs}`),
            tpotHist: histogram(
              sql`case when ${decodable} then ${decodeMs} / (${sample.outputTokens} - 1) end`,
              AGGREGATES.tpotBucketsMs,
            ),
            tokensPerSecondHist: histogram(
              sql`case when ${decodable} then ${number(AGGREGATES.msPerSecond)} * (${sample.outputTokens} - 1) / ${decodeMs} end`,
              AGGREGATES.tokensPerSecondBuckets,
            ),
            ...versionFields(now),
          }),
        )
        .from(sample)
        .where(sql`${sample.ended} = 1`)
        .groupBy(
          sql`${sample.hour}`,
          sample.sellerNodeId,
          sample.modelId,
          sql`${sample.variant}`,
          sql`${sample.quantization}`,
        ),
    ),
    database.delete(aggProbeDaily).where(eq(aggProbeDaily.day, bounds.day)),
    database.insert(aggProbeDaily).select(
      database
        .select(
          ordered(aggProbeDaily, {
            day: sql<string>`${bounds.day}`,
            sellerNodeId: hourly.sellerNodeId,
            modelId: hourly.modelId,
            variant: hourly.variant,
            quantization: hourly.quantization,
            completed: sql<number>`sum(${hourly.completed})`,
            failed: sql<number>`sum(${hourly.failed})`,
            firstTextHist: histogramSum(hourly.firstTextHist),
            tpotHist: histogramSum(hourly.tpotHist, AGGREGATES.tpotBucketsMs),
            tokensPerSecondHist: histogramSum(
              hourly.tokensPerSecondHist,
              AGGREGATES.tokensPerSecondBuckets,
            ),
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
        ),
    ),
  ];
}

export function probeMarks(
  database: CollectorDatabase,
  day: (value: ReturnType<typeof dayOf>) => { day: SQL.Aliased<string> },
  since: number,
) {
  const probeDay = dayOf(probeObservations.at);
  return database
    .insert(aggDirtyDays)
    .select(
      database
        .selectDistinct(day(probeDay))
        .from(probeObservations)
        .where(
          and(gte(probeObservations.insertedAt, since), isNotNull(probeDay)),
        ),
    )
    .onConflictDoNothing();
}
