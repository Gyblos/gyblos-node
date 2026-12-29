import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  sqliteView,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

import { EVENT } from '@gyblos/sdk-analytics';

export { preparedReports } from '@gyblos/worker/prepared';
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
    visit: text('visit'),
  },
  (table) => [
    index('intents_visit').on(table.visit),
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
    replays: integer('replays').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.name, table.operation] }),
    uniqueIndex('one_signup_per_owner')
      .on(table.owner)
      .where(sql`${table.name} = ${sql.raw("'" + EVENT.SIGNUP + "'")}`),
    index('facts_owner').on(table.owner),
    index('facts_expiry').on(table.received),
    index('facts_window').on(table.occurred),
    index('credits_by_owner')
      .on(table.owner, table.occurred, table.operation)
      .where(sql`${table.name} = ${EVENT.CREDIT}`.inlineParams()),
  ],
);

export const accounts = sqliteTable(
  'analytics_accounts',
  {
    owner: text('owner').primaryKey(),
    covered: integer('covered').notNull(),
    signup: integer('signup').notNull(),
    signupDay: integer('signup_day').notNull(),
  },
  (table) => [index('accounts_cohort').on(table.signupDay)],
);

export const activity = sqliteTable(
  'analytics_activity',
  {
    owner: text('owner').notNull(),
    day: integer('day').notNull(),
    first: integer('first').notNull(),
    last: integer('last').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.owner, table.day] }),
    index('activity_expiry').on(table.day),
  ],
);

export const credits = sqliteTable(
  'analytics_credits',
  {
    operation: text('operation').primaryKey(),
    owner: text('owner').notNull(),
    credited: integer('credited').notNull(),
  },
  (table) => [
    index('credits_order').on(table.owner, table.credited, table.operation),
    index('credits_expiry').on(table.credited),
  ],
);

const metric = (name: string) => integer(name).notNull();
export const cohorts = sqliteTable('analytics_cohorts', {
  signupDay: integer('signup_day').primaryKey(),
  version: metric('version'),
  through: metric('through'),
  signups: metric('signups'),
  incomplete: metric('incomplete'),
  activated: metric('activated'),
  activationEligible: metric('activation_eligible'),
  paid: metric('paid'),
  paidEligible: metric('paid_eligible'),
  repeated: metric('repeated'),
  repeatEligible: metric('repeat_eligible'),
  retainedD1: metric('retained_d1'),
  eligibleD1: metric('eligible_d1'),
  retainedD7: metric('retained_d7'),
  eligibleD7: metric('eligible_d7'),
  retainedD30: metric('retained_d30'),
  eligibleD30: metric('eligible_d30'),
});

export const pending = sqliteTable(
  'analytics_pending',
  {
    signupDay: integer('signup_day').primaryKey(),
    due: integer('due').notNull(),
  },
  (table) => [index('pending_deadline').on(table.due, table.signupDay)],
);

export const rates = sqliteView('analytics_cohort_rates', {
  signupDay: integer('signup_day'),
  version: integer('version'),
  through: integer('through'),
  activation7d: real('activation_7d'),
  paid30d: real('paid_30d'),
  repeat30d: real('repeat_30d'),
  retentionD1: real('retention_d1'),
  retentionD7: real('retention_d7'),
  retentionD30: real('retention_d30'),
}).as(sql`SELECT signup_day,version,through,
 1.0*activated/nullif(activation_eligible,0) AS activation_7d,
 1.0*paid/nullif(paid_eligible,0) AS paid_30d,
 1.0*repeated/nullif(repeat_eligible,0) AS repeat_30d,
 1.0*retained_d1/nullif(eligible_d1,0) AS retention_d1,
 1.0*retained_d7/nullif(eligible_d7,0) AS retention_d7,
 1.0*retained_d30/nullif(eligible_d30,0) AS retention_d30
 FROM ${cohorts}`);

export const forgotten = sqliteTable(
  'analytics_forgotten',
  {
    reference: text('reference').primaryKey(),
    removed: integer('removed').notNull(),
  },
  (table) => [index('forgotten_expiry').on(table.removed)],
);
export const reads = sqliteTable(
  'analytics_reads',
  {
    id: integer('id').primaryKey(),
    operator: text('operator').notNull(),
    accessed: integer('accessed').notNull(),
  },
  (table) => [index('reads_expiry').on(table.accessed)],
);

export const landings = sqliteTable(
  'analytics_landings',
  {
    id: text('id').primaryKey(),
    received: integer('received').notNull(),
    source: text('source').notNull(),
    referrer: text('referrer').notNull(),
    campaign: text('campaign').notNull(),
    language: text('language').notNull(),
    ticket: text('ticket').unique(),
    clicked: integer('clicked'),
    arrived: integer('arrived'),
    visit: text('visit'),
  },
  (fields) => [
    index('landings_expiry').on(fields.received),
    index('landings_visit').on(fields.visit),
  ],
);
