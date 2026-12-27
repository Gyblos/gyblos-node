import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const challenges = sqliteTable(
  'buyer_challenges',
  {
    digest: text('digest').primaryKey(),
    node: text('node').notNull(),
    code: text('code').notNull(),
    interval: integer('interval').notNull(),
    next: integer('next').notNull(),
    expiry: integer('expiry').notNull(),
  },
  (table) => [index('buyer_challenge_expiry').on(table.expiry)],
);

export const sessions = sqliteTable(
  'buyer_sessions',
  {
    digest: text('digest').primaryKey(),
    node: text('node').notNull(),
    accountCreatedAt: integer('account_created_at'),
    account: text('account').notNull(),
    expiry: integer('expiry').notNull(),
  },
  (table) => [
    index('buyer_sessions_account').on(table.account),
    index('buyer_sessions_expiry').on(table.expiry),
  ],
);
