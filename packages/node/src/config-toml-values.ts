import { parseHttpsOrigin } from '@gyblos/protocol/https-peer';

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
export function integer(value: unknown): number {
  if (typeof value !== 'bigint') fail();
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) fail();
  return parsed;
}
export function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') fail();
  return value;
}
export function numbers(value: unknown): unknown {
  if (typeof value === 'bigint') {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed)) fail();
    return parsed;
  }
  if (Array.isArray(value)) return value.map(numbers);
  if (value && typeof value === 'object') {
    const out: Table = {};
    for (const [key, item] of Object.entries(value)) out[key] = numbers(item);
    return out;
  }
  return value;
}
export function optionalText(row: Table, key: string): string | null {
  return row[key] === undefined ? null : text(row[key]);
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

export function sellerHttpsSettings(
  origin: unknown,
  iroh: unknown,
  relay: string | null,
  direct: readonly unknown[],
): { httpsOrigin?: string; irohAvailable?: true } {
  if (iroh !== undefined && (iroh !== true || origin === undefined)) fail();
  if (origin === undefined) return {};
  try {
    const httpsOrigin = parseHttpsOrigin(origin);
    return iroh || relay || direct.length
      ? { httpsOrigin, irohAvailable: true }
      : { httpsOrigin };
  } catch {
    return fail();
  }
}
