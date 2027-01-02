import {
  index,
  integer as int,
  primaryKey,
  sqliteTable as table,
  text,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';

export function productSignals(
  participant: AnySQLiteColumn,
  call: AnySQLiteColumn,
  order: AnySQLiteColumn,
) {
  const member = () =>
    text('owner')
      .notNull()
      .references(() => participant, { onDelete: 'cascade' });
  const paths = table('product_paths', {
    owner: member().primaryKey(),
    byok: int('byok'),
    network: int('network'),
    managed: int('managed'),
  });
  const refusals = table(
    'product_refusals',
    {
      owner: member(),
      day: int('day').notNull(),
      code: int('code').notNull(),
      model: text('model').notNull(),
      first: int('first').notNull(),
      total: int('total').notNull(),
    },
    (fields) => [
      primaryKey({
        columns: [fields.owner, fields.day, fields.code, fields.model],
      }),
      index('product_refusal_time').on(fields.day),
    ],
  );
  const choices = table(
    'product_choices',
    {
      id: text('id')
        .primaryKey()
        .references(() => call, { onDelete: 'cascade' }),
      owner: member(),
      alternate: int('alternate').notNull(),
      created: int('created').notNull(),
    },
    (fields) => [
      index('product_choice_time').on(fields.created),
      index('product_choice_owner').on(fields.owner),
    ],
  );
  const checkout = table(
    'product_checkout',
    {
      id: text('id')
        .primaryKey()
        .references(() => order, { onDelete: 'cascade' }),
      owner: member(),
      reason: text('reason').notNull(),
      created: int('created').notNull(),
    },
    (fields) => [
      index('product_checkout_time').on(fields.created),
      index('product_checkout_owner').on(fields.owner),
    ],
  );
  const coverage = table('product_coverage', {
    hour: int('hour').primaryKey(),
    timings: int('timings').notNull(),
    orders: int('orders').notNull(),
  });

  return { paths, refusals, choices, checkout, coverage };
}

export function productOutcomes(
  participant: AnySQLiteColumn,
  login: AnySQLiteColumn,
  order: AnySQLiteColumn,
) {
  const activities = table(
    'product_activities',
    {
      owner: text('owner')
        .notNull()
        .references(() => participant, { onDelete: 'cascade' }),
      day: int('day').notNull(),
      kind: text('kind').notNull(),
      total: int('total').notNull(),
    },
    (fields) => [
      primaryKey({ columns: [fields.owner, fields.day, fields.kind] }),
      index('product_activity_time').on(fields.day, fields.kind),
    ],
  );
  const exits = table('product_exits', {
    id: text('id')
      .primaryKey()
      .references(() => login, { onDelete: 'cascade' }),
    reason: text('reason').notNull(),
  });
  const reviewReasons = table(
    'product_reviews',
    {
      id: text('id')
        .notNull()
        .references(() => order, { onDelete: 'cascade' }),
      owner: text('owner')
        .notNull()
        .references(() => participant, { onDelete: 'cascade' }),
      reason: text('reason').notNull(),
      created: int('created').notNull(),
    },
    (fields) => [
      primaryKey({ columns: [fields.id, fields.reason] }),
      index('product_review_time').on(fields.created),
      index('product_review_owner').on(fields.owner),
    ],
  );
  return { activities, exits, reviewReasons };
}

export const progress = table('product_progress', {
  id: int('id').primaryKey(),
  since: int('since').notNull(),
  checked: int('checked').notNull(),
  position: int('position').notNull().default(0),
  scanStart: int('scan_start'),
  scanned: int('scanned'),
  gap: int('gap'),
});
