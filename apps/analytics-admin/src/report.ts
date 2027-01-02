import { z } from 'zod/mini';

import { client } from './client-report';
import { economics } from './economy-report';
import { friction } from './friction-report';
import { delivery, health, settlement } from './health-report';
import { attention, logins, setupActions } from './issue-report';
import { landing } from './landing-report';
import { count, eligible, onboarding, RULES, small } from './validation';
import { comparison } from './weekly';

export { RULES };
const cohort = z.strictObject({
  signup_day: count,
  through: count,
  signups: eligible,
  activated: z.nullable(count),
  activation_eligible: small,
  paid: z.nullable(count),
  paid_eligible: small,
  repeated: z.nullable(count),
  repeat_eligible: small,
  retained_d1: z.nullable(count),
  eligible_d1: small,
  retained_d7: z.nullable(count),
  eligible_d7: small,
  retained_d30: z.nullable(count),
  eligible_d30: small,
});
export const stages = {
  signup: 'New accounts',
  sessions: 'Successful logins',
  created: 'API keys issued',
  played: 'Successful Playground calls',
  external: 'Successful external calls',
  revoked: 'API keys revoked',
  ordered: 'Top-ups started',
  credited: 'Credited top-ups',
} as const;
const networkProvider = 'gyblos';
export const providers = [
  'all',
  networkProvider,
  'managed',
  'openrouter',
  'openai',
  'anthropic',
] as const;
const days = z.union([z.literal(RULES.week), z.literal(RULES.week * 2)]);
export type Filter = { days: number; provider: (typeof providers)[number] };
export function filters(url: URL): Filter | undefined {
  const params = url.searchParams;
  for (const key of params.keys())
    if (
      (key !== 'days' && key !== 'provider') ||
      params.getAll(key).length !== 1
    )
      return;
  const period = params.get('days') ?? String(RULES.week);
  const provider = providers.find(
    (value) => value === (params.get('provider') ?? 'all'),
  );
  if (
    !provider ||
    ![String(RULES.week), String(RULES.week * 2)].includes(period)
  )
    return;
  return { days: Number(period), provider };
}
export const labels = {
  visit: 'Login page view',
  dashboard: 'Dashboard view',
  model_select: 'Model selection',
  base_url_copy: 'Base URL copied',
  key_copy: 'Key copied',
  playground_start: 'Playground submitted',
  provider_connect: 'Connect provider',
  welcome_claim: 'Welcome credit requested',
  card_select: 'Card selected',
  usdc_select: 'USDC selected',
  amount_under_10: 'Less than $10',
  amount_10_to_49: '$10 to $49.99',
  amount_50_plus: '$50 or more',
  topup_opened: 'Add credits opened',
  curl: 'cURL example',
  python: 'Python example',
  typescript: 'TypeScript example',
} as const;
const catalog = <T extends object>(source: T) =>
  z.custom<keyof T>(
    (key) => typeof key === 'string' && Object.hasOwn(source, key),
  );
const activities = z
  .array(
    z.strictObject({
      stage: catalog(stages),
      attempts: eligible,
      people: eligible,
    }),
  )
  .check(
    z.maxLength(Object.keys(stages).length),
    z.refine(
      (rows) =>
        new Set(rows.map((row) => row.stage)).size === rows.length &&
        rows.every((row) => row.attempts >= row.people),
    ),
  );
const period = z.strictObject({
  landing: z.optional(landing),
  client: z.optional(z.nullable(client)),
  path: z.optional(z.nullable(onboarding)),
  days,
  previous: activities,
  previousCore: small,
  visits: z.nullable(
    z
      .strictObject({ visits: eligible, clicked: eligible, linked: eligible })
      .check(
        z.refine(
          (row) => row.visits >= row.clicked && row.clicked >= row.linked,
        ),
      ),
  ),
  actions: z
    .array(
      z.strictObject({
        action: catalog(labels),
        accounts: eligible,
        attempts: eligible,
      }),
    )
    .check(
      z.maxLength(Object.keys(labels).length),
      z.refine(
        (rows) =>
          new Set(rows.map((row) => row.action)).size === rows.length &&
          rows.every((row) => row.attempts >= row.accounts),
      ),
    ),
  series: z
    .array(z.strictObject({ day: count, accounts: eligible }))
    .check(z.maxLength(RULES.week * 2)),
});
const shape = z.strictObject({
  preparedAt: z.optional(count),
  delivery,
  period: z.optional(period),
  through: count,
  loginClicks: small,
  active: z.nullable(
    z.strictObject({
      daily: small,
      weekly: small,
      monthly: eligible,
      core: small,
    }),
  ),
  events: activities,
  cohorts: z.array(cohort).check(z.maxLength(RULES.days)),
});
export type Report = z.infer<typeof shape>;
export function metrics(row: Report['cohorts'][number]) {
  return [
    [row.activated, row.activation_eligible],
    [row.paid, row.paid_eligible],
    [row.repeated, row.repeat_eligible],
    [row.retained_d1, row.eligible_d1],
    [row.retained_d7, row.eligible_d7],
    [row.retained_d30, row.eligible_d30],
  ] as const;
}
export function parseReport(input: unknown, now: number) {
  const report = shape.parse(input);
  const cutoff = Math.floor(now / RULES.day) * RULES.day;
  if (
    (report.preparedAt !== undefined &&
      (report.preparedAt < cutoff ||
        report.preparedAt > now ||
        now - report.preparedAt > RULES.scanAge)) ||
    report.through > cutoff ||
    report.through % RULES.day ||
    new Set(report.cohorts.map((row) => row.signup_day)).size !==
      report.cohorts.length
  )
    throw Error();
  for (const row of report.cohorts) {
    if (
      row.through > report.through ||
      row.through <= row.signup_day ||
      row.signup_day % RULES.day ||
      row.through % RULES.day ||
      row.signup_day < report.through - RULES.days * RULES.day
    )
      throw Error();
    for (const [n, d] of metrics(row))
      if (n === null ? d !== null : d === null || n > d || d > row.signups)
        throw Error();
  }
  if (report.period) {
    const { days, series, visits } = report.period;
    if (
      series.some(
        (point, i) =>
          point.day % RULES.day ||
          point.day >= report.through ||
          point.day < report.through - days * RULES.day ||
          (i > 0 && point.day <= (series[i - 1]?.day ?? 0)),
      ) ||
      (visits && (!report.loginClicks || report.loginClicks < visits.clicked))
    )
      throw Error();
  }
  return report;
}
const money = z.strictObject({
  available: count,
  held: count,
  credited: count,
  consumed: count,
  payers: eligible,
  orders: eligible,
});
const keys = z.strictObject({
  issued: eligible,
  owners: eligible,
  active: count,
  revoked: count,
});
const fundingCount = z.union([z.literal(0), eligible]);
const route = z.strictObject({
  funding: z.optional(
    z.strictObject({
      free: fundingCount,
      welcome: fundingCount,
      unknown: fundingCount,
    }),
  ),
  provider: z.enum([
    networkProvider,
    'managed',
    'openrouter',
    'openai',
    'anthropic',
  ]),
  accounts: eligible,
  requests: eligible,
  successes: count,
  cancelled: count,
  interrupted: count,
  errors: count,
  models: count,
  sellers: count,
});
const attribution = z
  .strictObject({
    subsidy: z.nullable(
      z
        .strictObject({
          accounts: eligible,
          activated: eligible,
          reported: count,
        })
        .check(z.refine((row) => row.accounts >= row.activated)),
    ),
    exhaustion: z.nullable(
      z
        .strictObject({
          eligible,
          prior: count,
          converted: count,
          p50: z.nullable(count),
          p95: z.nullable(count),
        })
        .check(
          z.refine(
            (row) =>
              row.prior + row.converted <= row.eligible &&
              (row.converted < RULES.minimum
                ? row.p50 === null && row.p95 === null
                : row.p50 !== null &&
                  row.p95 !== null &&
                  row.p50 <= row.p95 &&
                  row.p95 < RULES.conversion * RULES.day),
          ),
        ),
    ),
  })
  .check(z.refine((data) => !!(data.exhaustion || data.subsidy)));
export const gateway = z
  .strictObject({
    asOf: count,
    days: z.optional(days),
    logins: z.optional(z.nullable(logins)),
    activities: z.optional(z.nullable(setupActions)),
    attention: z.optional(attention),
    health,
    preparedAt: z.optional(count),
    settlement,
    queue: z.optional(
      z.strictObject({ lagging: z.boolean(), erasing: z.boolean() }),
    ),
    friction: z.optional(z.nullable(friction)),
    comparison: z.optional(z.nullable(comparison)),
    welcome: z.optional(z.nullable(attribution)),
    economics: z.optional(economics),
    money: z.nullable(money),
    balanceAsOf: z.optional(count),
    keys: z.nullable(keys),
    routes: z.array(route).check(z.maxLength(RULES.providers)),
  })
  .check(
    z.refine(
      ({ money, keys, routes, balanceAsOf, asOf, preparedAt }) =>
        (preparedAt === undefined ||
          (preparedAt <= asOf &&
            asOf - preparedAt <= RULES.scanAge &&
            preparedAt >= asOf - (asOf % RULES.day))) &&
        (balanceAsOf === undefined || balanceAsOf <= asOf) &&
        (!money ||
          (money.credited === money.available + money.held + money.consumed &&
            money.orders >= money.payers)) &&
        (!keys ||
          (keys.active + keys.revoked <= keys.issued &&
            keys.owners <= keys.issued)) &&
        new Set(routes.map((row) => row.provider)).size === routes.length &&
        routes.every(
          (row) =>
            (!row.funding ||
              (row.provider === networkProvider &&
                row.requests ===
                  row.funding.free +
                    row.funding.welcome +
                    row.funding.unknown)) &&
            row.requests >= row.accounts &&
            row.requests >=
              row.successes + row.cancelled + row.interrupted + row.errors,
        ),
    ),
  );
export const grants = z
  .strictObject({
    asOf: count,
    budget: count,
    consumed: count,
    reserved: count,
    expired: count,
    spendable: count,
  })
  .check(
    z.refine(
      (row) =>
        row.budget ===
        row.consumed + row.expired + row.spendable + row.reserved,
    ),
  );
export type Operations = {
  network: z.infer<typeof gateway> | null;
  welcome: z.infer<typeof grants> | null;
};
