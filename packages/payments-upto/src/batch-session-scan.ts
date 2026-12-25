import { signature } from '@solana/kit';

import { canonicalJson } from '@gyblos/protocol';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';
import {
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import type { BatchPaths, BatchRecord } from './batch-session-types';
import { BATCH_SCAN_STATE } from './constants';

const FIELDS = [
  'version',
  'channelId',
  'terms',
  'scannedThrough',
  'openingTransaction',
] as const;

export interface BatchScanCheckpoint {
  scannedThrough: string;
  openingTransaction: string;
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
    !signatureValid(row.scannedThrough) ||
    !signatureValid(row.openingTransaction)
  )
    return undefined;
  return {
    scannedThrough: row.scannedThrough,
    openingTransaction: row.openingTransaction,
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
      }),
      BATCH_SCAN_STATE.maxBytes,
    );
  } catch {
    return undefined;
  }
}

export async function saveBatchScan(
  paths: BatchPaths,
  current: {
    record: Pick<BatchRecord, 'terms' | 'channelId'>;
    signal: AbortSignal;
    proof: { fresh(): string | undefined };
  },
  scannedThrough: string | undefined,
): Promise<void> {
  const openingTransaction = current.proof.fresh();
  if (!scannedThrough || !openingTransaction || current.signal.aborted) return;
  await writeBatchScanCheckpoint(
    paths,
    current.record.terms,
    current.record.channelId,
    { scannedThrough, openingTransaction },
  );
}
