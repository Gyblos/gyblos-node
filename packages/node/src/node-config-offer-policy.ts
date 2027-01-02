import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

import { NODE_CONFIG_ISSUE_CODES as CODE } from './constants';
import {
  flag,
  optional,
  requiredField,
  table,
  unknownKeys,
  withoutUndefined,
  type ConfigPath,
  type ConfigTable,
  type IssueList,
} from './node-config-fields';
import { CONCURRENT_REQUESTS_KEY, readLimit } from './node-config-limits';
import { usdcToAtomic } from './node-config-price';

export interface OfferPolicy {
  maxConcurrentRequests?: number;
  promotionBudgetUsdMicros?: number;
}

const PROMOTIONS = 'promotions';
const ACCEPTS = 'accepts_gyblos_credits';
const BUDGET = 'daily_budget_usd';
const OFFER_KEYS = [
  CONCURRENT_REQUESTS_KEY,
  PROMOTIONS,
  'model',
  'custom',
  'engine',
  'reasoning',
  'options',
  'price',
  'cost',
  'free',
];

function usdMicros(value: unknown, path: ConfigPath, issues: IssueList) {
  if (typeof value !== 'string') return issues.add(CODE.WRONG_TYPE, path);
  let amount: bigint;
  try {
    amount = usdcToAtomic(value);
  } catch {
    return issues.add(CODE.INVALID_CAP, path);
  }
  if (amount <= 0n || amount > BigInt(Number.MAX_SAFE_INTEGER))
    return issues.add(CODE.INVALID_CAP, path);
  return Number(amount);
}

function promotions(
  value: unknown,
  path: ConfigPath,
  issues: IssueList,
  paid: boolean,
) {
  const fields = table(value, path, issues);
  if (!fields) return undefined;
  unknownKeys(fields, path, [ACCEPTS, BUDGET], issues);
  if (!paid) return issues.add(CODE.INVALID_VALUE, path);
  const enabled = optional(fields, ACCEPTS, path, (item, at) =>
    flag(item, at, issues),
  );
  if (!enabled) {
    if (fields[BUDGET] !== undefined)
      issues.add(CODE.INVALID_VALUE, [...path, BUDGET]);
    return undefined;
  }
  return requiredField(fields, BUDGET, path, issues, (item, at) =>
    usdMicros(item, at, issues),
  );
}

export function readOfferPolicy(
  entry: ConfigTable,
  path: ConfigPath,
  issues: IssueList,
  paid: boolean,
): OfferPolicy {
  const maxConcurrentRequests = optional(
    entry,
    CONCURRENT_REQUESTS_KEY,
    path,
    (item, at) =>
      readLimit(item, at, issues, BATCH_SESSION_DEFAULTS.maxSessions),
  );
  const promotionBudgetUsdMicros = optional(
    entry,
    PROMOTIONS,
    path,
    (item, at) => promotions(item, at, issues, paid),
  );
  unknownKeys(entry, path, OFFER_KEYS, issues);
  return withoutUndefined({ maxConcurrentRequests, promotionBudgetUsdMicros });
}
