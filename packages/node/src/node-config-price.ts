// Exact USDC conversion and config.toml price bounds; pure, with no input values in errors.
// Buyer ceilings retain the protocol u64 range; seller TOML prices keep their existing narrower bound.
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';

import {
  NODE_CONFIG_ISSUE_CODES,
  NODE_CONFIG_LIMITS,
  NODE_ERROR_CODES,
  USDC_ATOMIC_UNITS_PER_USDC,
} from './constants';
import { NodeError } from './errors';
import {
  optional,
  requiredField,
  type ConfigPath,
  type ConfigTable,
  type IssueList,
} from './node-config-fields';

// No sign, exponent, leading zeros or empty part; trailing fractional zeros are dropped afterwards.
const PRICE_DECIMAL = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/;
const ZERO_DIGIT = '0';

function trimFraction(digits: string) {
  let end = digits.length;
  while (end > 0 && digits[end - 1] === ZERO_DIGIT) end--;
  return digits.slice(0, end);
}

export type PriceDecimal =
  | { ok: true; integer: string; fraction: string; canonical: string }
  | {
      ok: false;
      code:
        | typeof NODE_CONFIG_ISSUE_CODES.NON_CANONICAL_DECIMAL
        | typeof NODE_CONFIG_ISSUE_CODES.PRICE_OUT_OF_RANGE;
    };

// "0.10", "1.50" and "2.0" normalize to "0.1", "1.5" and "2"; precision is checked after normalizing.
function readDecimal(value: string, integerDigits: number): PriceDecimal {
  const match = PRICE_DECIMAL.exec(value);
  if (!match)
    return { ok: false, code: NODE_CONFIG_ISSUE_CODES.NON_CANONICAL_DECIMAL };
  const [, integer = '', written = ''] = match;
  const fraction = trimFraction(written);
  if (
    integer.length > integerDigits ||
    fraction.length > NODE_CONFIG_LIMITS.priceFractionDigits
  )
    return { ok: false, code: NODE_CONFIG_ISSUE_CODES.PRICE_OUT_OF_RANGE };
  const canonical = fraction ? `${integer}.${fraction}` : integer;
  return { ok: true, integer, fraction, canonical };
}

export function readPriceDecimal(value: string): PriceDecimal {
  return readDecimal(value, NODE_CONFIG_LIMITS.priceIntegerDigits);
}

export function priceDecimalField(
  value: unknown,
  path: ConfigPath,
  issues: IssueList,
) {
  if (typeof value !== 'string')
    return issues.add(NODE_CONFIG_ISSUE_CODES.WRONG_TYPE, path);
  const price = readPriceDecimal(value);
  return price.ok ? price.canonical : issues.add(price.code, path);
}

export const RATE_FIELDS = {
  input: 'input_per_mtok',
  output: 'output_per_mtok',
  cached: 'cached_input_per_mtok',
} as const;

export function tokenRates(
  row: ConfigTable,
  path: ConfigPath,
  issues: IssueList,
) {
  const rate = (item: unknown, at: ConfigPath) =>
    priceDecimalField(item, at, issues);
  const read = (key: string) => requiredField(row, key, path, issues, rate);
  return {
    inputPerMtok: read(RATE_FIELDS.input),
    outputPerMtok: read(RATE_FIELDS.output),
    cachedInputPerMtok: optional(row, RATE_FIELDS.cached, path, rate),
  };
}

function atomicUnits(price: Extract<PriceDecimal, { ok: true }>): bigint {
  const fraction = price.fraction.padEnd(
    NODE_CONFIG_LIMITS.priceFractionDigits,
    ZERO_DIGIT,
  );
  return BigInt(price.integer) * USDC_ATOMIC_UNITS_PER_USDC + BigInt(fraction);
}

// General USDC ceilings fit the existing protocol u64 range, independently of seller TOML price caps.
export function usdcToAtomic(decimal: string): bigint {
  const parsed = readDecimal(decimal, PUBLIC_RECORD_LIMITS.maxAtomicDigits);
  if (!parsed.ok) throw new NodeError(NODE_ERROR_CODES.INVALID_PRICE);
  const amount = atomicUnits(parsed);
  if (amount > BigInt(PUBLIC_RECORD_LIMITS.maxAtomic))
    throw new NodeError(NODE_ERROR_CODES.INVALID_PRICE);
  return amount;
}

// USDC per million tokens to atomic units (10^-6 USDC) per million tokens, the protocol v2 price unit.
export function pricePerMtokToAtomicPerMtok(decimal: string): bigint {
  const price = readPriceDecimal(decimal);
  if (!price.ok) throw new NodeError(NODE_ERROR_CODES.INVALID_PRICE);
  return atomicUnits(price);
}

export function atomicToUsdc(amount: bigint): string {
  if (amount < 0n) throw new NodeError(NODE_ERROR_CODES.INVALID_PRICE);
  const whole = amount / USDC_ATOMIC_UNITS_PER_USDC;
  const fraction = trimFraction(
    String(amount % USDC_ATOMIC_UNITS_PER_USDC).padStart(
      NODE_CONFIG_LIMITS.priceFractionDigits,
      ZERO_DIGIT,
    ),
  );
  return fraction ? whole + '.' + fraction : String(whole);
}
