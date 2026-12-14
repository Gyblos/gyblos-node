import { dirname } from 'node:path';

import type { HomeEnvironment } from '@gyblos/config/home';
import { batchSellerPathsIn } from '@gyblos/config/home-payments';
import type { SellerRentRecovery } from '@gyblos/payments-upto/batch-rent-reclaim';
import {
  ensurePrivateDirectory,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { SELLER_RENT_STATE } from './constants';

export interface SellerRentTotals {
  lamports: bigint;
  channels: number;
}

function invalidTotals(): never {
  throw new TypeError('Invalid seller rent totals');
}

function totalsOf(value: unknown): SellerRentTotals {
  if (typeof value !== 'object' || value === null) return invalidTotals();
  if (!('version' in value) || value.version !== SELLER_RENT_STATE.version)
    return invalidTotals();
  if (
    !('lamports' in value) ||
    typeof value.lamports !== 'string' ||
    !/^\d+$/.test(value.lamports)
  )
    return invalidTotals();
  if (
    !('channels' in value) ||
    typeof value.channels !== 'number' ||
    !Number.isSafeInteger(value.channels) ||
    value.channels < 0
  )
    return invalidTotals();
  return { lamports: BigInt(value.lamports), channels: value.channels };
}

async function storedTotals(
  environment: HomeEnvironment,
): Promise<SellerRentTotals | undefined> {
  const text = await readPrivateFile(
    batchSellerPathsIn(environment).rentTotals,
    SELLER_RENT_STATE.maxBytes,
  );
  return text === undefined ? undefined : totalsOf(JSON.parse(text));
}

export async function readSellerRentTotals(
  environment: HomeEnvironment,
): Promise<SellerRentTotals> {
  const stored = await storedTotals(environment).catch(() => undefined);
  return stored ?? { lamports: 0n, channels: 0 };
}

export async function addSellerRentRecovery(
  environment: HomeEnvironment,
  recovery: SellerRentRecovery,
): Promise<void> {
  if (
    recovery.lamports < 0n ||
    !Number.isSafeInteger(recovery.channels) ||
    recovery.channels < 0
  )
    throw new RangeError('Invalid seller rent recovery');
  const path = batchSellerPathsIn(environment).rentTotals;
  const current = await readSellerRentTotals(environment);
  await ensurePrivateDirectory(dirname(path));
  await writePrivateFile(
    path,
    JSON.stringify({
      version: SELLER_RENT_STATE.version,
      lamports: (current.lamports + recovery.lamports).toString(),
      channels: current.channels + recovery.channels,
      updatedAt: new Date().toISOString(),
    }),
    SELLER_RENT_STATE.maxBytes,
  );
}
