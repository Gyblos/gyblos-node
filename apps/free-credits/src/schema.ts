import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

import { CREDIT_RESERVATION_STATES } from './constants';

export const creditGrants = sqliteTable('credit_grants', {
  id: text('id').primaryKey(),
  buyer: text('buyer').notNull(),
  budgetTokens: integer('budget_tokens').notNull(),
  remainingTokens: integer('remaining_tokens').notNull(),
  expiresAt: integer('expires_at').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const creditClaims = sqliteTable('credit_claims', {
  githubUserId: integer('github_user_id').primaryKey(),
  grantId: text('grant_id')
    .notNull()
    .references(() => creditGrants.id),
  claimedDay: text('claimed_day').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const creditDailyClaims = sqliteTable('credit_daily_claims', {
  day: text('day').primaryKey(),
  claims: integer('claims').notNull(),
});

export const creditReservations = sqliteTable(
  'credit_reservations',
  {
    id: text('id').primaryKey(),
    grantId: text('grant_id')
      .notNull()
      .references(() => creditGrants.id),
    seller: text('seller').notNull(),
    reservedTokens: integer('reserved_tokens').notNull(),
    actualTokens: integer('actual_tokens'),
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
