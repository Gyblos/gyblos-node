import { and, asc, between, eq, type SQL } from 'drizzle-orm';

import { AGG_STATE_ID, type CollectorChain } from './constants';
import type { CollectorDatabase } from './d1-client';
import { dayOfTime } from './days';
import {
  aggDays,
  aggDirtyDays,
  aggProbeHourly,
  aggSellerFirstTextHourly,
  aggSellerHourly,
  aggSellerSpeedHourly,
  aggState,
} from './schema';
import { inRange } from './sql-primitives';
import { captureStartQueries } from './stats-coverage-read';
import {
  byModelCompleted,
  modelColumns,
  modelTotals,
  topModels,
  totals,
} from './stats-read';
import { decodeRows, firstTextRows, probeRows } from './stats-speed-read';
import type { StatsWindowReader } from './stats-store';
import { chainWindow } from './stats-window-chain-read';
import { bucketOf, inHours, type StatsWindow } from './windows';

const hourly = aggSellerHourly;

function bucketTotals(
  orm: CollectorDatabase,
  window: StatsWindow,
  condition?: SQL,
) {
  const hours = inHours(window);
  const bucket = bucketOf(hourly.hour, hours.cuts);
  return orm
    .select({ bucket, ...totals(hourly) })
    .from(hourly)
    .where(and(inRange(hourly.hour, hours), condition))
    .groupBy(bucket, hourly.paid)
    .orderBy(asc(bucket), asc(hourly.paid));
}

function bucketCoverageQueries(orm: CollectorDatabase, window: StatsWindow) {
  const first = dayOfTime(window.start);
  const last = dayOfTime(window.end - 1);
  return [
    orm
      .select({ day: aggDays.day, cutoff: aggDays.cutoff })
      .from(aggDays)
      .where(between(aggDays.day, first, last)),
    orm
      .select({ day: aggDirtyDays.day })
      .from(aggDirtyDays)
      .where(between(aggDirtyDays.day, first, last)),
    orm
      .select({ scannedAt: aggState.scannedAt })
      .from(aggState)
      .where(eq(aggState.id, AGG_STATE_ID)),
    ...captureStartQueries(orm),
  ] as const;
}

function sellerModels(orm: CollectorDatabase, condition: SQL | undefined) {
  return orm
    .select({
      ...totals(hourly),
      modelId: hourly.modelId,
      variant: hourly.variant,
      quantization: hourly.quantization,
    })
    .from(hourly)
    .where(and(condition, topModels(orm, condition, hourly)))
    .groupBy(...modelColumns(hourly), hourly.paid)
    .orderBy(...byModelCompleted(hourly));
}

const coverageOf = (
  days: { day: string; cutoff: number }[],
  pending: { day: string }[],
  state: { scannedAt: number }[],
  receiptStart: { day: string | null }[],
  eventStart: { at: number | null }[],
) => ({
  days,
  pending,
  scannedAt: state[0]?.scannedAt ?? null,
  receiptStart,
  eventStart,
});

export function windowReader(
  orm: CollectorDatabase,
  chain: CollectorChain,
): StatsWindowReader {
  return {
    async networkWindow(window) {
      const [rows, ...coverage] = await orm.batch([
        bucketTotals(orm, window),
        ...bucketCoverageQueries(orm, window),
      ]);
      return { totals: rows, coverage: coverageOf(...coverage) };
    },
    async modelsWindow(window) {
      const hours = inHours(window);
      const speed = aggSellerSpeedHourly;
      const [models, decode] = await orm.batch([
        modelTotals(orm, inRange(hourly.hour, hours), hourly),
        decodeRows(orm, speed, inRange(speed.hour, hours)),
      ]);
      return { models, decode };
    },
    async sellerWindow(nodeId, window) {
      const mine = eq(hourly.sellerNodeId, nodeId);
      const speed = aggSellerSpeedHourly;
      const hours = inHours(window);
      const first = aggSellerFirstTextHourly;
      const probe = aggProbeHourly;
      const [rows, models, decode, firstText, probed, ...coverage] =
        await orm.batch([
          bucketTotals(orm, window, mine),
          sellerModels(orm, and(mine, inRange(hourly.hour, hours))),
          decodeRows(
            orm,
            speed,
            and(eq(speed.sellerNodeId, nodeId), inRange(speed.hour, hours)),
          ),
          firstTextRows(
            orm,
            first,
            and(eq(first.sellerNodeId, nodeId), inRange(first.hour, hours)),
          ),
          probeRows(
            orm,
            probe,
            and(eq(probe.sellerNodeId, nodeId), inRange(probe.hour, hours)),
          ),
          ...bucketCoverageQueries(orm, window),
        ]);
      return {
        totals: rows,
        models,
        decode,
        firstText,
        probe: probed,
        coverage: coverageOf(...coverage),
      };
    },
    chainWindow: (window) => chainWindow(orm, window, chain),
  };
}
