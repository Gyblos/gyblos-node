import { z } from 'zod/mini';

export const RULES = {
  micros: 1000000,
  percent: 100,
  day: 86400000,
  minimum: 10,
  days: 90,
  enabled: '1',
  denied: 404,
  outage: 503,
  precision: 6,
  providers: 5,
  timeout: 5000,
} as const;
const count = z.int().check(z.nonnegative());
const eligible = z.int().check(z.gte(RULES.minimum));
const small = z.nullable(eligible);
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
  sessions: 'Successful logins',
  created: 'API keys issued',
  revoked: 'API keys revoked',
  external: 'Successful external calls',
  credited: 'Credited top-ups',
} as const;
const shape = z.strictObject({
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
  events: z
    .array(
      z.strictObject({
        stage: z.keyof(
          z.object({
            sessions: count,
            created: count,
            revoked: count,
            external: count,
            credited: count,
          }),
        ),
        attempts: eligible,
        people: eligible,
      }),
    )
    .check(z.maxLength(Object.keys(stages).length)),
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
  if (
    report.events.some((row) => row.people > row.attempts) ||
    new Set(report.events.map((row) => row.stage)).size !== report.events.length
  )
    throw Error();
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
const route = z.strictObject({
  provider: z.enum(['gyblos', 'managed', 'openrouter', 'openai', 'anthropic']),
  accounts: eligible,
  requests: eligible,
  successes: count,
  cancelled: count,
  interrupted: count,
  errors: count,
  models: count,
  sellers: count,
});
export const gateway = z
  .strictObject({
    asOf: count,
    money: z.nullable(money),
    keys: z.nullable(keys),
    routes: z.array(route).check(z.maxLength(RULES.providers)),
  })
  .check(
    z.refine(
      ({ money, keys, routes }) =>
        (!money ||
          (money.credited === money.available + money.held + money.consumed &&
            money.orders >= money.payers)) &&
        (!keys ||
          (keys.active + keys.revoked <= keys.issued &&
            keys.owners <= keys.issued)) &&
        new Set(routes.map((row) => row.provider)).size === routes.length &&
        routes.every(
          (row) =>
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
