import { BUYER_CONFIG_TOML_CODES } from './buyer-init-constants';
import { atomicToUsdc, usdcToAtomic } from './node-config-price';

export class BuyerConfigTomlError extends Error {
  constructor(
    readonly code: (typeof BUYER_CONFIG_TOML_CODES)[keyof typeof BUYER_CONFIG_TOML_CODES] = BUYER_CONFIG_TOML_CODES.INVALID,
  ) {
    super(code);
    this.name = 'BuyerConfigTomlError';
  }
}

export type Table = Record<string, unknown>;

export function fail(): never {
  throw new BuyerConfigTomlError();
}
export function record(value: unknown): Table {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  return value as Table;
}
export function table(value: unknown, keys: readonly string[]): Table {
  const row = record(value);
  for (const key of Reflect.ownKeys(row))
    if (!keys.includes(key as string)) fail();
  return row;
}
export function text(value: unknown): string {
  if (typeof value !== 'string' || !value) fail();
  return value;
}
export function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) fail();
  return value;
}
export function usdc(value: unknown): string {
  if (typeof value !== 'string') fail();
  try {
    return usdcToAtomic(value).toString();
  } catch {
    return fail();
  }
}
export function usdcOut(value: unknown): string {
  try {
    return atomicToUsdc(BigInt(text(value)));
  } catch {
    return fail();
  }
}
