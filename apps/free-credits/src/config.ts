import {
  publicAddress,
  publicIdentifier,
} from '@gyblos/protocol/public-validation';

import { CREDIT_DEFAULTS, CREDIT_LIMITS, CREDIT_VARS } from './constants';

export interface CreditConfig {
  authPublicKey: string;
  grantPublicKey: string;
  designatedSellers: string[];
  models: readonly string[];
  grantValueUsdMicros: number;
  grantTtlDays: number;
  claimCap: number;
  minAccountAgeMonths: number;
}

const PLAIN_INTEGER = new RegExp(
  `^[0-9]{1,${CREDIT_LIMITS.maxConfigIntegerDigits}}$`,
  'u',
);

function text(vars: Record<string, unknown>, name: string): string | null {
  const value = vars[name];
  if (typeof value !== 'string' || value.trim() === '') return null;
  return value.trim();
}

function integer(
  vars: Record<string, unknown>,
  name: string,
  minimum: number,
  maximum: number,
  fallback?: number,
): number | null {
  const raw = vars[name];
  if (raw === undefined) return fallback ?? null;
  if (typeof raw !== 'string' || !PLAIN_INTEGER.test(raw)) return null;
  const value = Number(raw);
  return value >= minimum && value <= maximum ? value : null;
}

function address(value: string | null): string | null {
  if (value === null) return null;
  try {
    return publicAddress(value);
  } catch {
    return null;
  }
}

function sellers(raw: string | null): string[] | null {
  if (raw === null) return [];
  const list: string[] = [];
  for (const entry of raw.split(',').map((item) => item.trim())) {
    if (entry === '') return null;
    const valid = address(entry);
    if (valid === null) return null;
    list.push(valid);
  }
  return list;
}

export function parseCreditConfig(
  vars: Record<string, unknown>,
): CreditConfig | null {
  const authPublicKey = address(text(vars, CREDIT_VARS.AUTH_PUBLIC_KEY));
  const grantPublicKey = address(text(vars, CREDIT_VARS.GRANT_PUBLIC_KEY));
  const designatedSellers = sellers(text(vars, CREDIT_VARS.DESIGNATED_SELLERS));
  let models: readonly string[] = CREDIT_DEFAULTS.models;
  if (vars[CREDIT_VARS.MODELS] !== undefined) {
    const raw = text(vars, CREDIT_VARS.MODELS);
    if (!raw) return null;
    try {
      models = raw.split(',').map((id) => publicIdentifier(id.trim()));
    } catch {
      return null;
    }
    if (new Set(models).size !== models.length) return null;
  }
  const grantValue = integer(
    vars,
    CREDIT_VARS.GRANT_VALUE_USD_MICROS,
    1,
    Number.MAX_SAFE_INTEGER,
    CREDIT_DEFAULTS.grantValueUsdMicros,
  );
  const grantTtlDays = integer(
    vars,
    CREDIT_VARS.GRANT_TTL_DAYS,
    1,
    CREDIT_LIMITS.maxDays,
    CREDIT_DEFAULTS.grantTtlDays,
  );
  const cap = integer(
    vars,
    CREDIT_VARS.CLAIM_CAP,
    1,
    Number.MAX_SAFE_INTEGER,
    CREDIT_DEFAULTS.claimCap,
  );
  const minMonths = integer(
    vars,
    CREDIT_VARS.MIN_ACCOUNT_AGE_MONTHS,
    1,
    CREDIT_LIMITS.maxMinAccountAgeMonths,
    CREDIT_DEFAULTS.minAccountAgeMonths,
  );
  if (
    authPublicKey === null ||
    grantPublicKey === null ||
    designatedSellers === null ||
    (designatedSellers.length > 0 &&
      designatedSellers.length !== models.length) ||
    grantTtlDays === null ||
    grantValue === null ||
    cap === null ||
    minMonths === null
  )
    return null;
  return {
    authPublicKey,
    grantPublicKey,
    designatedSellers,
    models,
    grantValueUsdMicros: grantValue,
    grantTtlDays,
    claimCap: cap,
    minAccountAgeMonths: minMonths,
  };
}
