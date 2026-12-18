import { FREE_CREDIT, V2_PRICING } from '@gyblos/protocol/constants';
import { publicAddress } from '@gyblos/protocol/public-validation';

import {
  CREDIT_DEFAULTS,
  CREDIT_LIMITS,
  CREDIT_VARS,
  DAY_MS,
} from './constants';

export interface CreditConfig {
  githubClientId: string;
  grantPublicKey: string;
  designatedSellers: string[];
  tokenPriceUsdMicrosPerMillion: number;
  grantValueUsdMicros: number;
  grantTtlMs: number;
  dailyClaimCap: number;
  minAccountAgeMonths: number;
}

const PLAIN_INTEGER = new RegExp(
  `^[0-9]{1,${CREDIT_LIMITS.maxConfigIntegerDigits}}$`,
  'u',
);

export function tokenBudget(
  grantValueUsdMicros: number,
  priceUsdMicrosPerMillion: number,
): number {
  return Number(
    (BigInt(grantValueUsdMicros) * BigInt(V2_PRICING.tokensPerUnit)) /
      BigInt(priceUsdMicrosPerMillion),
  );
}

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
    if (entry === '') continue;
    const valid = address(entry);
    if (valid === null) return null;
    list.push(valid);
  }
  return list;
}

export function parseCreditConfig(
  vars: Record<string, unknown>,
): CreditConfig | null {
  const githubClientId = text(vars, CREDIT_VARS.GITHUB_CLIENT_ID);
  const grantPublicKey = address(text(vars, CREDIT_VARS.GRANT_PUBLIC_KEY));
  const designatedSellers = sellers(text(vars, CREDIT_VARS.DESIGNATED_SELLERS));
  const tokenPrice = integer(
    vars,
    CREDIT_VARS.TOKEN_PRICE_USD_MICROS_PER_MILLION,
    1,
    Number.MAX_SAFE_INTEGER,
  );
  const grantValue = integer(
    vars,
    CREDIT_VARS.GRANT_VALUE_USD_MICROS,
    1,
    Number.MAX_SAFE_INTEGER,
    CREDIT_DEFAULTS.grantValueUsdMicros,
  );
  const ttlDays = integer(
    vars,
    CREDIT_VARS.GRANT_TTL_DAYS,
    1,
    CREDIT_LIMITS.maxGrantTtlDays,
    CREDIT_DEFAULTS.grantTtlDays,
  );
  const dailyCap = integer(
    vars,
    CREDIT_VARS.DAILY_CLAIM_CAP,
    1,
    Number.MAX_SAFE_INTEGER,
    CREDIT_DEFAULTS.dailyClaimCap,
  );
  const minMonths = integer(
    vars,
    CREDIT_VARS.MIN_ACCOUNT_AGE_MONTHS,
    1,
    CREDIT_LIMITS.maxMinAccountAgeMonths,
    CREDIT_DEFAULTS.minAccountAgeMonths,
  );
  if (
    githubClientId === null ||
    grantPublicKey === null ||
    designatedSellers === null ||
    tokenPrice === null ||
    grantValue === null ||
    ttlDays === null ||
    dailyCap === null ||
    minMonths === null
  )
    return null;
  const budget = tokenBudget(grantValue, tokenPrice);
  if (
    budget < CREDIT_LIMITS.minBudgetTokens ||
    budget > FREE_CREDIT.maxBudgetTokens
  )
    return null;
  return {
    githubClientId,
    grantPublicKey,
    designatedSellers,
    tokenPriceUsdMicrosPerMillion: tokenPrice,
    grantValueUsdMicros: grantValue,
    grantTtlMs: ttlDays * DAY_MS,
    dailyClaimCap: dailyCap,
    minAccountAgeMonths: minMonths,
  };
}
