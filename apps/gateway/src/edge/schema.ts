import { sql } from 'drizzle-orm';
import {
  index,
  integer as int,
  primaryKey,
  sqliteView,
  sqliteTable as table,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

import type { Funding } from '../constants';
import { productOutcomes, productSignals } from './product-schema';

const id = () => text('id').primaryKey();
const stamp = (name: string) => int(name, { mode: 'timestamp_ms' });
const times = () => ({
  createdAt: stamp('created_at').notNull(),
  updatedAt: stamp('updated_at').notNull(),
});
const owner = () =>
  text('owner')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' });
export const user = table('user', {
  id: id(),
  name: text('name').notNull().unique(),
  email: text('email').notNull().unique(),
  emailVerified: int('email_verified', { mode: 'boolean' }).notNull(),
  image: text('image'),
  ...times(),
});
export const session = table(
  'session',
  {
    id: id(),
    expiresAt: stamp('expires_at').notNull(),
    token: text('token').notNull().unique(),
    ...times(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (t) => [index('session_user').on(t.userId)],
);
export const account = table(
  'account',
  {
    id: id(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: stamp('access_token_expires_at'),
    refreshTokenExpiresAt: stamp('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    ...times(),
  },
  (t) => [index('account_user').on(t.userId)],
);
export const verification = table(
  'verification',
  {
    id: id(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: stamp('expires_at').notNull(),
    ...times(),
  },
  (t) => [index('verification_item').on(t.identifier)],
);
export const apikey = table(
  'apikey',
  {
    id: id(),
    configId: text('config_id').notNull(),
    name: text('name'),
    start: text('start'),
    referenceId: text('reference_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    prefix: text('prefix'),
    key: text('key').notNull().unique(),
    refillInterval: int('refill_interval'),
    refillAmount: int('refill_amount'),
    lastRefillAt: stamp('last_refill_at'),
    enabled: int('enabled', { mode: 'boolean' }),
    rateLimitEnabled: int('rate_limit_enabled', { mode: 'boolean' }),
    rateLimitTimeWindow: int('rate_limit_time_window'),
    rateLimitMax: int('rate_limit_max'),
    requestCount: int('request_count'),
    remaining: int('remaining'),
    lastRequest: stamp('last_request'),
    expiresAt: stamp('expires_at'),
    ...times(),
    permissions: text('permissions'),
    metadata: text('metadata'),
  },
  (t) => [index('key_user').on(t.referenceId)],
);
export const policies = table('key_policy', {
  id: text('id')
    .primaryKey()
    .references(() => apikey.id, { onDelete: 'cascade' }),
  daily: int('daily').notNull(),
  external: int('external', { mode: 'boolean' }).notNull(),
  managed: int('managed', { mode: 'boolean' }).notNull().default(false),
  tail: text('tail').notNull(),
  revoked: int('revoked'),
});
export const connections = table(
  'connections',
  {
    owner: owner(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    secret: text('secret').notNull(),
    tail: text('tail').notNull(),
    updated: int('updated').notNull(),
  },
  (t) => [primaryKey({ columns: [t.owner, t.provider] })],
);
export const requests = table(
  'requests',
  {
    id: id(),
    owner: owner(),
    keyId: text('key_id').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    status: text('status').notNull(),
    code: int('code'),
    started: int('started').notNull(),
    latency: int('latency'),
    firstToken: int('first_token'),
    input: int('input'),
    cachedInput: int('cached_input'),
    byokOperation: text('byok_operation'),
    funding: text('funding').$type<Funding>(),
    output: int('output'),
  },
  (t) => [
    index('user_requests').on(t.owner, t.started),
    index('key_requests').on(t.owner, t.keyId, t.started),
    index('expiry').on(t.started),
    uniqueIndex('requests_byok_operation')
      .on(t.byokOperation)
      .where(sql`${t.byokOperation} IS NOT NULL`),
  ],
);
const creditOwner = () => text('owner').references(() => user.id);

export const topups = table(
  'credit_orders',
  {
    id: id(),
    owner: creditOwner().notNull(),
    method: text('method').notNull(),
    cents: int('cents').notNull(),
    created: int('created').notNull(),
    reference: text('reference').unique(),
    recipient: text('recipient'),
    checkout: text('checkout').unique(),
    checked: int('checked'),
  },
  (t) => [
    index('credit_orders_owner').on(t.owner, t.created),
    index('credit_orders_pending').on(t.method, t.checked, t.created),
  ],
);
export const ledger = table(
  'credit_ledger',
  {
    seq: int('seq').primaryKey({ autoIncrement: true }),
    operation: text('operation').notNull().unique(),
    owner: creditOwner().notNull(),
    kind: text('kind').notNull(),
    ref: text('ref').notNull(),
    proof: text('proof').unique(),
    amount: int('amount').notNull(),
    available: int('available').notNull(),
    held: int('held').notNull(),
    created: int('created').notNull(),
  },
  (t) => [index('credit_ledger_owner').on(t.owner, t.seq)],
);
export const reviews = table(
  'credit_reviews',
  {
    proof: text('proof').primaryKey(),
    owner: creditOwner(),
    created: int('created').notNull(),
  },
  (t) => [index('credit_reviews_owner').on(t.owner)],
);
export const managedCalls = table(
  'managed_calls',
  {
    id: id(),
    operation: text('operation').notNull().unique(),
    owner: creditOwner().notNull(),
    keyId: text('key_id').notNull(),
    seller: text('seller').notNull(),
    alias: text('alias').notNull(),
    model: text('model').notNull(),
    transport: text('transport').notNull(),
    inputRate: text('input_rate').notNull(),
    cachedInputRate: text('cached_input_rate'),
    outputRate: text('output_rate').notNull(),
    maxInput: int('max_input').notNull(),
    maxOutput: int('max_output').notNull(),
    ceiling: int('ceiling').notNull(),
    created: int('created').notNull(),
    review: int('review').notNull(),
    checked: int('checked'),
    resolved: int('resolved'),
    cost: int('cost'),
    input: int('input'),
    cachedInput: int('cached_input'),
    output: int('output'),
    approved: text('approved'),
    cumulative: text('cumulative'),
    deposit: text('deposit'),
    batchId: text('batch_id'),
  },
  (t) => [
    index('managed_seller_active').on(t.seller, t.resolved, t.review),
    index('managed_unresolved').on(t.resolved, t.review),
    index('managed_receipt_checks').on(
      t.transport,
      t.resolved,
      t.checked,
      t.review,
    ),
    index('managed_owner').on(t.owner, t.created),
  ],
);

export const keyTotals = sqliteView('gateway_key_totals', {
  issued: int('issued'),
  owners: int('owners'),
  revoked: int('revoked'),
  active: int('active'),
}).as(sql`SELECT COUNT(*) AS issued, COUNT(DISTINCT k.reference_id) AS owners,
 COUNT(p.revoked) AS revoked, COUNT(*) FILTER (WHERE p.revoked IS NULL AND k.enabled=1) AS active
 FROM ${apikey} k JOIN ${policies} p ON p.id=k.id`);

export const cohorts = table(
  'gateway_cohorts',
  {
    signupDay: int('signup_day').notNull(),
    activityDay: int('activity_day').notNull(),
    activeOwners: int('active_owners').notNull(),
    successfulRequests: int('successful_requests').notNull(),
  },
  (t) => [primaryKey({ columns: [t.activityDay, t.signupDay] })],
);

export const promotionMembers = table('promotion_members', {
  githubId: text('github_id').primaryKey(),
  createdAt: int('created_at').notNull(),
  buyerNode: text('buyer_node'),
});

export const inferenceTimings = table('inference_timings', {
  id: text('id')
    .primaryKey()
    .references(() => requests.id, { onDelete: 'cascade' }),
  version: int('version').notNull(),
  streamed: int('streamed').notNull(),
  duration: int('duration'),
  first: int('first_output'),
  text: int('first_text'),
  reasoning: int('first_reasoning'),
  tool: int('first_tool'),
  tps: int('milli_tps'),
  cached: int('cached'),
  reasoningTokens: int('reasoning_tokens'),
  finalized: int('finalized').notNull(),
  outcome: text('outcome').notNull(),
});
export const accessCounts = table(
  'inference_access',
  {
    owner: owner(),
    day: int('day').notNull(),
    kind: text('kind').notNull(),
    code: int('code').notNull(),
    total: int('total').notNull(),
  },
  (fields) => [
    primaryKey({
      columns: [fields.owner, fields.day, fields.kind, fields.code],
    }),
    index('access_expiry').on(fields.day),
  ],
);

export const participants = table('product_members', {
  owner: owner().primaryKey(),
  person: text('person').notNull().unique(),
  since: int('since').notNull(),
});
export const visits = table(
  'product_visits',
  {
    token: text('token').primaryKey(),
    visit: text('visit').notNull().unique(),
    started: int('started').notNull(),
    person: text('person').references(() => participants.person, {
      onDelete: 'cascade',
    }),
  },
  (fields) => [
    index('product_visit_age').on(fields.started),
    index('product_visit_owner').on(fields.person),
  ],
);
export const logins = table(
  'product_logins',
  {
    id: id(),
    visit: text('visit')
      .notNull()
      .references(() => visits.visit, { onDelete: 'cascade' }),
    started: int('started').notNull(),
    completed: int('completed'),
    registered: int('registered'),
  },
  (fields) => [
    index('product_login_visit').on(fields.visit),
    index('product_login_age').on(fields.started),
  ],
);
export const deliveries = table(
  'product_deliveries',
  {
    person: text('person')
      .notNull()
      .references(() => participants.person, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    source: text('source').notNull(),
    operation: text('operation').notNull().unique(),
    occurred: int('occurred').notNull(),
    sent: int('sent'),
    attempted: int('attempted'),
  },
  (fields) => [
    primaryKey({ columns: [fields.person, fields.name, fields.source] }),
    index('product_dispatch').on(
      fields.sent,
      fields.attempted,
      fields.occurred,
    ),
    index('product_expiry').on(fields.occurred),
  ],
);
export const withdrawals = table(
  'product_withdrawals',
  {
    owner: owner().primaryKey(),
    requested: int('requested').notNull(),
  },
  (fields) => [index('product_withdrawal_age').on(fields.requested)],
);

export const removals = table(
  'product_removals',
  {
    reference: text('reference').primaryKey(),
    requested: int('requested').notNull(),
  },
  (fields) => [index('product_erasure').on(fields.requested)],
);

export const { paths, refusals, choices, checkout, coverage } = productSignals(
  participants.owner,
  managedCalls.id,
  topups.id,
);

export { progress } from './product-schema';
export { preparedReports } from '@gyblos/worker/prepared';
export { reportSnapshot } from '@gyblos/worker/snapshot';

export const { activities, exits, reviewReasons } = productOutcomes(
  participants.owner,
  logins.id,
  topups.id,
);
