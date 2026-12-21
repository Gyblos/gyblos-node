import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';

import type { TelemetryEvent } from '@gyblos/protocol/telemetry';

export const probeObservations = sqliteTable(
  'collector_probe_observations',
  {
    eventKey: text('event_key').primaryKey(),
    envelopeId: text('envelope_id').notNull(),
    eventIndex: integer('event_index').notNull(),
    type: text('type').$type<TelemetryEvent['type']>().notNull(),
    at: integer('at').notNull(),
    requestId: text('request_id'),
    sellerNodeId: text('seller_node_id'),
    modelId: text('model_id').notNull(),
    recordJson: text('record_json').notNull(),
    insertedAt: integer('inserted_at').notNull(),
  },
  (table) => [
    index('collector_probe_observations_by_at').on(table.at),
    index('collector_probe_observations_by_inserted').on(table.insertedAt),
  ],
);

function probeFigures() {
  return {
    sellerNodeId: text('seller_node_id').notNull(),
    modelId: text('model_id').notNull(),
    variant: text('variant').notNull(),
    quantization: text('quantization').notNull(),
    completed: integer('completed').notNull(),
    failed: integer('failed').notNull(),
    firstTextHist: text('first_text_hist').notNull(),
    tpotHist: text('tpot_hist').notNull(),
    tokensPerSecondHist: text('tokens_per_second_hist').notNull(),
    formulaVersion: integer('formula_version').notNull(),
    aggregatedAt: integer('aggregated_at').notNull(),
  };
}

export const aggProbeHourly = sqliteTable(
  'collector_agg_probe_hourly',
  { hour: integer('hour').notNull(), ...probeFigures() },
  (table) => [
    primaryKey({
      columns: [
        table.hour,
        table.sellerNodeId,
        table.modelId,
        table.variant,
        table.quantization,
      ],
    }),
    index('collector_agg_probe_hourly_by_seller').on(
      table.sellerNodeId,
      table.hour,
    ),
  ],
);

export const aggProbeDaily = sqliteTable(
  'collector_agg_probe_daily',
  { day: text('day').notNull(), ...probeFigures() },
  (table) => [
    primaryKey({
      columns: [
        table.day,
        table.sellerNodeId,
        table.modelId,
        table.variant,
        table.quantization,
      ],
    }),
    index('collector_agg_probe_daily_by_seller').on(
      table.sellerNodeId,
      table.day,
    ),
  ],
);
