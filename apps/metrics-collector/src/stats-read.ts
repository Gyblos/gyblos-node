import {
  and,
  asc,
  between,
  count,
  countDistinct,
  desc,
  eq,
  inArray,
  lt,
  lte,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';

import { AGGREGATES, FIRST_SEEN_KINDS } from './constants';
import type { CollectorDatabase } from './d1-client';
import type { DayRange } from './days';
import {
  aggChainDaily,
  aggDemandDaily,
  aggFailuresDaily,
  aggModelObservedDaily,
  aggNetworkDaily,
  aggObservedDaily,
  aggOriginDaily,
  aggSellerBuyersDaily,
  aggSellerDaily,
  aggSellerHourly,
  chainCursor,
  firstSeen,
} from './schema';
import {
  HISTOGRAM_KEYS,
  RECEIPT_TOTAL_KEYS,
  type ReceiptTotalKey,
  type ReceiptTotals,
} from './schema-aggregates';
import { distinctWhere, histogramSum, total } from './sql-primitives';
import { coverageQueries, demandRequests } from './stats-coverage-read';
import { firstPublicDay } from './stats-history';
import { decodeModels, sellerTimings, timingsOf } from './stats-speed-read';
import type { ModelIdentity, StatsDayReader } from './stats-store';

export type SellerTable = typeof aggSellerDaily | typeof aggSellerHourly;
type TotalsTable = SellerTable | typeof aggNetworkDaily;
// Each summed field keeps its schema type: numbers stay numbers, histograms stay JSON text.
type SummedTotals = {
  [K in ReceiptTotalKey]: K extends 'paid'
    ? TotalsTable['paid']
    : SQL<ReceiptTotals[K]>;
};
// The receipt totals of a seller or network table, summed over the grouped rows: the paid flag is a
// group column, histograms are summed bucket by bucket, everything else is added.
export function totals(table: TotalsTable) {
  const fields = Object.fromEntries(
    RECEIPT_TOTAL_KEYS.map((key) => [
      key,
      key === 'paid'
        ? table.paid
        : HISTOGRAM_KEYS.has(key)
          ? histogramSum(table[key])
          : total(table[key]),
    ]),
  ) as SummedTotals;
  return {
    ...fields,
    aggregatedAt: sql<number | null>`max(${table.aggregatedAt})`,
    minFormulaVersion: sql<number | null>`min(${table.formulaVersion})`,
    maxFormulaVersion: sql<number | null>`max(${table.formulaVersion})`,
  };
}
const within = (column: SQLiteColumn, range: DayRange) =>
  between(column, range.from, range.to);
export const modelColumns = (table: SellerTable) =>
  [table.modelId, table.variant, table.quantization] as const;

function network(orm: CollectorDatabase, range: DayRange, today: string) {
  const net = aggNetworkDaily;
  const dem = aggDemandDaily;
  // The largest demand rows of each day, in SQL.
  const ranked = orm
    .select({
      day: dem.day,
      modelId: dem.modelId,
      unserved: dem.unserved,
      refusedBeforeSelection: dem.refusedBeforeSelection,
      connectFailed: dem.connectFailed,
      formulaVersion: dem.formulaVersion,
      aggregatedAt: dem.aggregatedAt,
      rank: sql<number>`row_number() over (partition by ${dem.day} order by ${demandRequests} desc, ${dem.modelId})`.as(
        'rank',
      ),
    })
    .from(dem)
    .where(within(dem.day, range))
    .as('ranked');
  const demand = {
    day: ranked.day,
    modelId: ranked.modelId,
    unserved: ranked.unserved,
    refusedBeforeSelection: ranked.refusedBeforeSelection,
    connectFailed: ranked.connectFailed,
    formulaVersion: ranked.formulaVersion,
    aggregatedAt: ranked.aggregatedAt,
  };
  return orm.batch([
    orm
      .select({
        day: net.day,
        ...totals(net),
        conflicts: total(net.conflicts),
        activeSellers: total(net.activeSellers),
        buyers: total(net.buyers),
        modelsServed: total(net.modelsServed),
      })
      .from(net)
      .where(within(net.day, range))
      .groupBy(net.day, net.paid)
      .orderBy(asc(net.day), asc(net.paid)),
    orm
      .select()
      .from(aggObservedDaily)
      .where(within(aggObservedDaily.day, range))
      .orderBy(asc(aggObservedDaily.day)),
    orm
      .select(demand)
      .from(ranked)
      .where(lte(ranked.rank, AGGREGATES.maxPublicDemandPerDay))
      .orderBy(asc(ranked.day), asc(ranked.rank)),
    orm
      .select()
      .from(aggOriginDaily)
      .where(within(aggOriginDaily.day, range))
      .orderBy(
        asc(aggOriginDaily.day),
        asc(aggOriginDaily.paid),
        asc(aggOriginDaily.clientKind),
      ),
    orm
      .select()
      .from(aggFailuresDaily)
      .where(within(aggFailuresDaily.day, range))
      .orderBy(
        asc(aggFailuresDaily.day),
        desc(aggFailuresDaily.events),
        asc(aggFailuresDaily.side),
        asc(aggFailuresDaily.clientKind),
        asc(aggFailuresDaily.event),
        asc(aggFailuresDaily.reason),
      ),
    orm
      .select({
        kind: firstSeen.kind,
        allTime: count(),
        newInRange: distinctWhere(
          firstSeen.id,
          within(firstSeen.firstDay, range),
        ),
      })
      .from(firstSeen)
      .where(
        and(
          inArray(firstSeen.kind, [
            FIRST_SEEN_KINDS.BUYER_FREE,
            FIRST_SEEN_KINDS.BUYER_PAID,
          ]),
          lt(firstSeen.firstDay, today),
        ),
      )
      .groupBy(firstSeen.kind),
    ...coverageQueries(orm, range),
  ]);
}

// Only the AGGREGATES.maxPublicModels models with the most completed requests (free and paid
// together) under `condition`; an uncorrelated subquery, so the cap counts models, not rows. `of`
// names the model columns of the table being filtered.
export function topModels(
  orm: CollectorDatabase,
  condition: SQL | undefined,
  daily: SellerTable = aggSellerDaily,
  of: {
    modelId: SQLiteColumn;
    variant: SQLiteColumn;
    quantization: SQLiteColumn;
  } = daily,
) {
  const top = orm
    .select({
      modelId: daily.modelId,
      variant: daily.variant,
      quantization: daily.quantization,
    })
    .from(daily)
    .where(condition)
    .groupBy(...modelColumns(daily))
    .orderBy(desc(total(daily.completed)), ...modelColumns(daily).map(asc))
    .limit(AGGREGATES.maxPublicModels);
  return sql`(${of.modelId}, ${of.variant}, ${of.quantization}) in ${top}`;
}
// Most completed first, free and paid of one model together.
export const byModelCompleted = (daily: SellerTable) => [
  desc(
    sql`sum(sum(${daily.completed})) over (partition by ${daily.modelId}, ${daily.variant}, ${daily.quantization})`,
  ),
  ...modelColumns(daily).map(asc),
  asc(daily.paid),
];

function exactModels(
  of: {
    modelId: SQLiteColumn;
    variant: SQLiteColumn;
    quantization: SQLiteColumn;
  },
  exact: ModelIdentity,
) {
  return and(
    eq(of.modelId, exact.modelId),
    eq(of.variant, exact.variant ?? ''),
    eq(of.quantization, exact.quantization ?? ''),
  );
}

function models(
  orm: CollectorDatabase,
  range: DayRange,
  exact?: ModelIdentity,
) {
  const inRange = within(aggSellerDaily.day, range);
  const seen = aggModelObservedDaily;
  return orm.batch([
    modelTotals(
      orm,
      inRange,
      aggSellerDaily,
      exact
        ? exactModels(aggSellerDaily, exact)
        : topModels(orm, inRange, aggSellerDaily),
    ),
    orm
      .select({
        modelId: seen.modelId,
        variant: seen.variant,
        quantization: seen.quantization,
        paid: seen.paid,
        buyerFirstTokenHist: histogramSum(seen.buyerFirstTokenHist),
        engineTpsHist: histogramSum(
          seen.engineTpsHist,
          AGGREGATES.tokensPerSecondBuckets,
        ),
      })
      .from(seen)
      .where(
        and(
          within(seen.day, range),
          exact
            ? exactModels(seen, exact)
            : topModels(orm, inRange, aggSellerDaily, seen),
        ),
      )
      .groupBy(seen.modelId, seen.variant, seen.quantization, seen.paid),
    decodeModels(orm, range, exact),
  ]);
}
export function modelTotals(
  orm: CollectorDatabase,
  inRange: SQL | undefined,
  daily: SellerTable = aggSellerDaily,
  leader?: SQL,
) {
  return orm
    .select({
      ...totals(daily),
      modelId: daily.modelId,
      variant: daily.variant,
      quantization: daily.quantization,
      sellers: countDistinct(daily.sellerNodeId),
    })
    .from(daily)
    .where(and(inRange, leader ?? topModels(orm, inRange, daily)))
    .groupBy(...modelColumns(daily), daily.paid)
    .orderBy(...byModelCompleted(daily));
}

function seller(orm: CollectorDatabase, nodeId: string, range: DayRange) {
  const daily = aggSellerDaily;
  const buyersTable = aggSellerBuyersDaily;
  const mine = and(eq(daily.sellerNodeId, nodeId), within(daily.day, range));
  return orm.batch([
    orm
      .select({ day: daily.day, ...totals(daily) })
      .from(daily)
      .where(mine)
      .groupBy(daily.day, daily.paid)
      .orderBy(asc(daily.day), asc(daily.paid)),
    orm
      .select({
        ...totals(daily),
        modelId: daily.modelId,
        variant: daily.variant,
        quantization: daily.quantization,
      })
      .from(daily)
      .where(and(mine, topModels(orm, mine)))
      .groupBy(...modelColumns(daily), daily.paid)
      .orderBy(...byModelCompleted(daily)),
    orm
      .select({
        day: buyersTable.day,
        paid: buyersTable.paid,
        buyers: buyersTable.buyers,
      })
      .from(buyersTable)
      .where(
        and(
          eq(buyersTable.sellerNodeId, nodeId),
          within(buyersTable.day, range),
        ),
      )
      .orderBy(asc(buyersTable.day), asc(buyersTable.paid)),
    ...sellerTimings(orm, nodeId, range),
  ]);
}

function chain(orm: CollectorDatabase, range: DayRange) {
  return orm.batch([
    orm
      .select()
      .from(aggChainDaily)
      .where(within(aggChainDaily.day, range))
      .orderBy(asc(aggChainDaily.day), asc(aggChainDaily.scope)),
    orm
      .select({
        backfillDone: chainCursor.backfillDone,
        updatedAt: chainCursor.updatedAt,
      })
      .from(chainCursor)
      .limit(1),
  ]);
}

export function dayStatsReader(orm: CollectorDatabase): StatsDayReader {
  return {
    firstDay: (resource, to, nodeId) =>
      firstPublicDay(orm, resource, to, nodeId),
    async network(range, today) {
      const [
        networkRows,
        observed,
        demand,
        origins,
        failures,
        buyerTotals,
        days,
        pending,
        receiptStart,
        eventStart,
        demandTotals,
      ] = await network(orm, range, today);
      return {
        coverage: {
          days,
          pending,
          receiptStart,
          eventStart,
          demand: demandTotals,
        },
        network: networkRows,
        observed,
        demand,
        origins,
        failures,
        buyerTotals,
      };
    },
    async models(range, exact) {
      const [rows, observed, decode] = await models(orm, range, exact);
      return { models: rows, observed, decode };
    },
    async seller(nodeId, range) {
      const [days, rows, buyers, ...speed] = await seller(orm, nodeId, range);
      return { days, models: rows, buyers, ...timingsOf(speed) };
    },
    async chain(range) {
      const [days, [cursor]] = await chain(orm, range);
      return {
        days,
        index: cursor
          ? {
              backfillDone: cursor.backfillDone === 1,
              updatedAt: cursor.updatedAt,
            }
          : null,
      };
    },
  };
}
