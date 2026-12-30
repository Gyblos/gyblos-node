import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  sqliteTable,
  sqliteView,
  text,
} from 'drizzle-orm/sqlite-core';

import { CREDIT_RESERVATION_STATES } from './constants';

export const creditGrants = sqliteTable('credit_grants', {
  id: text('id').primaryKey(),
  buyer: text('buyer').notNull(),
  budgetUsdMicros: integer('budget_usd_micros').notNull(),
  remainingUsdMicros: integer('remaining_usd_micros').notNull(),
  expiresAt: integer('expires_at').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const creditClaims = sqliteTable(
  'credit_claims',
  {
    githubUserId: integer('github_user_id').primaryKey(),
    grantId: text('grant_id')
      .notNull()
      .references(() => creditGrants.id),
    claimedDay: text('claimed_day').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('claims_by_grant').on(table.grantId)],
);

export const creditReservations = sqliteTable(
  'credit_reservations',
  {
    id: text('id').primaryKey(),
    grantId: text('grant_id')
      .notNull()
      .references(() => creditGrants.id),
    seller: text('seller').notNull(),
    modelId: text('model_id').notNull(),
    inputUsdMicrosPerMillion: integer('input_usd_micros_per_million').notNull(),
    cachedInputUsdMicrosPerMillion: integer(
      'cached_input_usd_micros_per_million',
    ),
    outputUsdMicrosPerMillion: integer(
      'output_usd_micros_per_million',
    ).notNull(),
    reservedUsdMicros: integer('reserved_usd_micros').notNull(),
    actualUsdMicros: integer('actual_usd_micros'),
    state: text('state', {
      enum: [
        CREDIT_RESERVATION_STATES.RESERVED,
        CREDIT_RESERVATION_STATES.REPORTED,
      ],
    }).notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [index('credit_reservations_by_grant').on(table.grantId)],
);

export const creditUsageTotals = sqliteView('credit_usage_totals', {
  budget: integer('budget'),
  remaining: integer('remaining'),
  reserved: integer('reserved'),
  consumed: integer('consumed'),
}).as(sql`SELECT
 COALESCE(SUM(budget_usd_micros),0) AS budget,
 COALESCE(SUM(remaining_usd_micros),0) AS remaining,
 (SELECT COALESCE(SUM(reserved_usd_micros),0) FROM ${creditReservations} WHERE state=${CREDIT_RESERVATION_STATES.RESERVED}) AS reserved,
 (SELECT COALESCE(SUM(actual_usd_micros),0) FROM ${creditReservations} WHERE state=${CREDIT_RESERVATION_STATES.REPORTED}) AS consumed
 FROM ${creditGrants}`);

export { reportSnapshot } from '@gyblos/worker/snapshot';
