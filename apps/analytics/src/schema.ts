import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

import { EVENT } from '@gyblos/sdk-analytics';

const envelope = () => ({
  version: integer('version').notNull(),
  name: text('name').notNull(),
  occurred: integer('occurred').notNull(),
  received: integer('received').notNull(),
});
export const intents = sqliteTable(
  'analytics_intents',
  {
    ...envelope(),
    id: text('id').primaryKey(),
    dimension: text('dimension').notNull(),
  },
  (table) => [
    index('intents_expiry').on(table.received),
    index('intents_window').on(table.occurred),
  ],
);

export const facts = sqliteTable(
  'analytics_facts',
  {
    ...envelope(),
    operation: text('operation').notNull(),
    owner: text('owner').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.name, table.operation] }),
    uniqueIndex('one_signup_per_owner')
      .on(table.owner)
      .where(sql`${table.name} = ${sql.raw("'" + EVENT.SIGNUP + "'")}`),
    index('facts_expiry').on(table.received),
    index('facts_window').on(table.occurred),
  ],
);
