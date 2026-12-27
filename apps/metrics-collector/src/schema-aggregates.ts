// Owns the typed aggregate tables (#351), matching migrations/0002 exactly (the schema test compares
// them). Every row is recomputed from raw rows; these declarations perform no I/O.
import { eq } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';

import { AGG_STATE_ID, type FirstSeenKind } from './constants';

// Additive receipt columns shared by the seller hourly, seller daily and network tables. Fresh
// builders per table, as Drizzle requires.
function receiptTotalColumns() {
  return {
    paid: integer('paid').notNull(),
    bilateral: integer('bilateral').notNull(),
    sellerOnly: integer('seller_only').notNull(),
    disputed: integer('disputed').notNull(),
    completed: integer('completed').notNull(),
    failed: integer('failed').notNull(),
    cancelled: integer('cancelled').notNull(),
    inputTokens: integer('input_tokens').notNull(),
    outputTokens: integer('output_tokens').notNull(),
    reasoningTokens: integer('reasoning_tokens').notNull(),
    reasoningUnknown: integer('reasoning_unknown').notNull(),
    amountAtomic: integer('amount_atomic').notNull(),
    feeAtomic: integer('fee_atomic').notNull(),
    firstTokenHist: text('first_token_hist').notNull(),
    totalHist: text('total_hist').notNull(),
  };
}
function version() {
  return {
    formulaVersion: integer('formula_version').notNull(),
    aggregatedAt: integer('aggregated_at').notNull(),
  };
}
function sellerModel() {
  return {
    sellerNodeId: text('seller_node_id').notNull(),
    modelId: text('model_id').notNull(),
    variant: text('variant').notNull(),
    quantization: text('quantization').notNull(),
  };
}

export const aggState = sqliteTable(
  'collector_agg_state',
  {
    id: integer('id').primaryKey(),
    scannedAt: integer('scanned_at').notNull(),
    formulaVersion: integer('formula_version').notNull(),
  },
  (table) => [
    check('collector_agg_state_id', eq(table.id, AGG_STATE_ID).inlineParams()),
  ],
);

export const aggDirtyDays = sqliteTable('collector_agg_dirty_days', {
  day: text('day').primaryKey(),
});

export const aggDays = sqliteTable('collector_agg_days', {
  day: text('day').primaryKey(),
  cutoff: integer('cutoff').notNull(),
  revision: integer('revision').notNull(),
});

export const aggSellerDaily = sqliteTable(
  'collector_agg_seller_daily',
  {
    day: text('day').notNull(),
    ...sellerModel(),
    ...receiptTotalColumns(),
    ...version(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.day,
        table.sellerNodeId,
        table.modelId,
        table.variant,
        table.quantization,
        table.paid,
      ],
    }),
    index('collector_agg_seller_daily_by_model').on(
      table.modelId,
      table.variant,
      table.quantization,
      table.day,
      table.paid,
    ),
  ],
);

export const aggSellerHourly = sqliteTable(
  'collector_agg_seller_hourly',
  {
    hour: integer('hour').notNull(),
    ...sellerModel(),
    ...receiptTotalColumns(),
    ...version(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.hour,
        table.sellerNodeId,
        table.modelId,
        table.variant,
        table.quantization,
        table.paid,
      ],
    }),
    index('collector_agg_seller_hourly_by_seller').on(
      table.sellerNodeId,
      table.hour,
    ),
  ],
);

export const aggSellerBuyersDaily = sqliteTable(
  'collector_agg_seller_buyers_daily',
  {
    day: text('day').notNull(),
    sellerNodeId: text('seller_node_id').notNull(),
    paid: integer('paid').notNull(),
    buyers: integer('buyers').notNull(),
    ...version(),
  },
  (table) => [
    primaryKey({ columns: [table.day, table.sellerNodeId, table.paid] }),
  ],
);

export const aggSellerSpeedHourly = sqliteTable(
  'collector_agg_seller_speed_hourly',
  {
    hour: integer('hour').notNull(),
    ...sellerModel(),
    paid: integer('paid').notNull(),
    tpotHist: text('tpot_hist').notNull(),
    tokensPerSecondHist: text('tokens_per_second_hist').notNull(),
    ...version(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.hour,
        table.sellerNodeId,
        table.modelId,
        table.variant,
        table.quantization,
        table.paid,
      ],
    }),
    index('collector_agg_seller_speed_hourly_by_seller').on(
      table.sellerNodeId,
      table.hour,
    ),
  ],
);

export const aggSellerSpeedDaily = sqliteTable(
  'collector_agg_seller_speed_daily',
  {
    day: text('day').notNull(),
    ...sellerModel(),
    paid: integer('paid').notNull(),
    tpotHist: text('tpot_hist').notNull(),
    tokensPerSecondHist: text('tokens_per_second_hist').notNull(),
    ...version(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.day,
        table.sellerNodeId,
        table.modelId,
        table.variant,
        table.quantization,
        table.paid,
      ],
    }),
    index('collector_agg_seller_speed_daily_by_seller').on(
      table.sellerNodeId,
      table.day,
    ),
    index('collector_agg_seller_speed_daily_by_model').on(
      table.modelId,
      table.variant,
      table.quantization,
      table.day,
      table.paid,
    ),
  ],
);

export const aggSellerFirstTextHourly = sqliteTable(
  'collector_agg_seller_first_text_hourly',
  {
    hour: integer('hour').notNull(),
    ...sellerModel(),
    paid: integer('paid').notNull(),
    firstTextHist: text('first_text_hist').notNull(),
    ...version(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.hour,
        table.sellerNodeId,
        table.modelId,
        table.variant,
        table.quantization,
        table.paid,
      ],
    }),
    index('collector_agg_seller_first_text_hourly_by_seller').on(
      table.sellerNodeId,
      table.hour,
    ),
  ],
);

export const aggSellerFirstTextDaily = sqliteTable(
  'collector_agg_seller_first_text_daily',
  {
    day: text('day').notNull(),
    ...sellerModel(),
    paid: integer('paid').notNull(),
    firstTextHist: text('first_text_hist').notNull(),
    ...version(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.day,
        table.sellerNodeId,
        table.modelId,
        table.variant,
        table.quantization,
        table.paid,
      ],
    }),
    index('collector_agg_seller_first_text_daily_by_seller').on(
      table.sellerNodeId,
      table.day,
    ),
  ],
);

export const aggNetworkDaily = sqliteTable(
  'collector_agg_network_daily',
  {
    day: text('day').notNull(),
    ...receiptTotalColumns(),
    conflicts: integer('conflicts').notNull(),
    activeSellers: integer('active_sellers').notNull(),
    buyers: integer('buyers').notNull(),
    modelsServed: integer('models_served').notNull(),
    ...version(),
  },
  (table) => [primaryKey({ columns: [table.day, table.paid] })],
);

export const aggObservedDaily = sqliteTable('collector_agg_observed_daily', {
  day: text('day').primaryKey(),
  buyerFirstTokenHist: text('buyer_first_token_hist').notNull(),
  buyerTotalHist: text('buyer_total_hist').notNull(),
  routeDirect: integer('route_direct').notNull(),
  routeRelay: integer('route_relay').notNull(),
  routeUnknown: integer('route_unknown').notNull(),
  ...version(),
});

export const aggDemandDaily = sqliteTable(
  'collector_agg_demand_daily',
  {
    day: text('day').notNull(),
    modelId: text('model_id').notNull(),
    unserved: integer('unserved').notNull(),
    refusedBeforeSelection: integer('refused_before_selection').notNull(),
    connectFailed: integer('connect_failed').notNull(),
    ...version(),
  },
  (table) => [primaryKey({ columns: [table.day, table.modelId] })],
);

export const firstSeen = sqliteTable(
  'collector_first_seen',
  {
    kind: text('kind').$type<FirstSeenKind>().notNull(),
    id: text('id').notNull(),
    firstDay: text('first_day').notNull(),
    firstAt: integer('first_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.kind, table.id] }),
    index('collector_first_seen_by_first_day').on(table.firstDay),
  ],
);

// The receipt total columns, in table order: the one list the aggregation, the reads and the response
// shapes follow.
export type ReceiptTotalKey = keyof ReturnType<typeof receiptTotalColumns>;
export const RECEIPT_TOTAL_KEYS = Object.keys(
  receiptTotalColumns(),
) as ReceiptTotalKey[];
// Histogram columns among them: summed bucket by bucket, never as numbers.
export const HISTOGRAM_KEYS: ReadonlySet<ReceiptTotalKey> = new Set([
  'firstTokenHist',
  'totalHist',
]);
export type ReceiptTotals = Pick<
  typeof aggSellerDaily.$inferSelect,
  ReceiptTotalKey
>;
