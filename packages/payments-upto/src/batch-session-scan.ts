import { signature } from '@solana/kit';

import { canonicalJson } from '@gyblos/protocol';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';
import {
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import type { BatchPaths } from './batch-session-types';
import { BATCH_SCAN_STATE } from './constants';

const FIELDS = [
  'version',
  'channelId',
  'terms',
  'scannedThrough',
  'openingTransaction',
  'stalledSlot',
  'closeBefore',
] as const;

export interface BatchScanCheckpoint {
  scannedThrough: string | null;
  openingTransaction: string | null;
  stalledSlot?: string | null;
  closeBefore?: string | null;
}

function signatureValid(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    signature(value);
    return true;
  } catch {
    return false;
  }
}

const slotValid = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{1,20}$/.test(value);

function valid(
  value: unknown,
  terms: PaymentSessionTerms,
  channelId: string,
): BatchScanCheckpoint | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== FIELDS.length ||
    !FIELDS.every((field) => Object.hasOwn(value, field))
  )
    return undefined;
  const row = value as Record<string, unknown>;
  if (
    row.version !== BATCH_SCAN_STATE.version ||
    row.channelId !== channelId ||
    row.terms !== canonicalJson(terms) ||
    !(row.scannedThrough === null || signatureValid(row.scannedThrough)) ||
    !(
      row.openingTransaction === null || signatureValid(row.openingTransaction)
    ) ||
    !(row.stalledSlot === null || slotValid(row.stalledSlot)) ||
    !(row.closeBefore === null || signatureValid(row.closeBefore))
  )
    return undefined;
  return {
    scannedThrough: row.scannedThrough,
    openingTransaction: row.openingTransaction,
    stalledSlot: row.stalledSlot,
    closeBefore: row.closeBefore,
  };
}

export async function readBatchScanCheckpoint(
  paths: BatchPaths,
  terms: PaymentSessionTerms,
  channelId: string,
): Promise<BatchScanCheckpoint | undefined> {
  if (!paths.scan) return undefined;
  try {
    const text = await readPrivateFile(paths.scan, BATCH_SCAN_STATE.maxBytes);
    if (text === undefined) return undefined;
    return valid(JSON.parse(text), terms, channelId);
  } catch {
    return undefined;
  }
}

export async function writeBatchScanCheckpoint(
  paths: BatchPaths,
  terms: PaymentSessionTerms,
  channelId: string,
  checkpoint: BatchScanCheckpoint,
): Promise<void> {
  if (!paths.scan) return;
  try {
    await writePrivateFile(
      paths.scan,
      JSON.stringify({
        version: BATCH_SCAN_STATE.version,
        channelId,
        terms: canonicalJson(terms),
        scannedThrough: checkpoint.scannedThrough,
        openingTransaction: checkpoint.openingTransaction,
        stalledSlot: checkpoint.stalledSlot ?? null,
        closeBefore: checkpoint.closeBefore ?? null,
      }),
      BATCH_SCAN_STATE.maxBytes,
    );
  } catch {
    return undefined;
  }
}

export async function restartMissingSearch(
  paths: BatchPaths,
  terms: PaymentSessionTerms,
  channelId: string,
  seenSlot: bigint,
): Promise<void> {
  const saved = await readBatchScanCheckpoint(paths, terms, channelId);
  if (!saved || (!saved.stalledSlot && !saved.closeBefore)) return;
  if (saved.stalledSlot && seenSlot < BigInt(saved.stalledSlot)) return;
  await writeBatchScanCheckpoint(paths, terms, channelId, {
    ...saved,
    stalledSlot: null,
    closeBefore: null,
  });
}
