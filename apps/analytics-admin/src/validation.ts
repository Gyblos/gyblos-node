import { z } from 'zod/mini';

export const RULES = {
  week: 7,
  clientDuration: 3_600_000,
  micros: 1000000,
  percent: 100,
  day: 86400000,
  minimum: 10,
  days: 90,
  conversion: 30,
  enabled: '1',
  denied: 404,
  outage: 503,
  precision: 6,
  providers: 5,
  timeout: 5000,
  scanAge: 900_000,
  auditAge: 3_600_000,
} as const;
export const count = z.int().check(z.nonnegative());
export const eligible = z.int().check(z.gte(RULES.minimum));
export const small = z.nullable(eligible);

const order = [
  'visits',
  'clicked',
  'verified',
  'signed',
  'registered',
  'keys',
  'external',
  'returned',
  'paid',
  'repeated',
] as const;
export const onboarding = z
  .strictObject({
    visits: eligible,
    clicked: eligible,
    verified: eligible,
    signed: eligible,
    registered: small,
    keys: small,
    external: small,
    returned: small,
    paid: small,
    repeated: small,
  })
  .check(
    z.refine((row) =>
      order.every((step, i) => {
        const previous = order[i - 1];
        const value = row[step];
        return !previous || value === null || value <= (row[previous] ?? 0);
      }),
    ),
  );
export const modelLimit = 128;
export const model = z
  .string()
  .check(
    z.maxLength(modelLimit),
    z.regex(
      /^(?:other|(?:gyblos|managed|openai|anthropic|openrouter)\/[A-Za-z0-9][A-Za-z0-9_.+:@/-]*)$/u,
    ),
  );
export const demand = z
  .array(z.strictObject({ model, accounts: eligible, attempts: eligible }))
  .check(
    z.maxLength(modelLimit + 1),
    z.refine(
      (rows) =>
        new Set(rows.map((row) => row.model)).size === rows.length &&
        rows.every((row) => row.attempts >= row.accounts),
    ),
  );
export const acquired = z
  .strictObject({
    accounts: eligible,
    keys: count,
    activated: count,
    afterKey: count,
    returned: count,
    errorsBefore: count,
    unactivated: count,
  })
  .check(
    z.refine(
      (row) =>
        row.activated + row.unactivated === row.accounts &&
        row.afterKey <= Math.min(row.activated, row.keys) &&
        row.returned <= row.activated &&
        row.errorsBefore <= row.accounts &&
        row.keys <= row.accounts,
    ),
  );
