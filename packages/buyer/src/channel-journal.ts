import { setTimeout as delay } from 'node:timers/promises';

import {
  batchPoolChannelPaths,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import type { BatchPoolEntry } from '@gyblos/payments-upto/batch-session';
import { heldInProcess, PrivateFileError } from '@gyblos/runtime/private-file';

const JOURNAL_RETRY_MS = 50;
const JOURNAL_WAIT_MS = 2_000;

export type CheckHeld = (
  sellerNodeId: string,
  signal: AbortSignal,
) => Promise<boolean>;

export function heldHere(
  error: unknown,
  pool: BatchPoolPaths,
  row: BatchPoolEntry,
): boolean {
  return (
    error instanceof PrivateFileError &&
    heldInProcess(
      (row.legacy
        ? pool.legacy
        : batchPoolChannelPaths(pool, row.terms.sellerNodeId)
      ).lock,
    )
  );
}

export async function heldJournal(
  checkHeld: CheckHeld | undefined,
  row: BatchPoolEntry,
  signal: AbortSignal,
  probe: () => Promise<boolean>,
  busy: unknown,
  pool: BatchPoolPaths,
): Promise<boolean> {
  const waiting = AbortSignal.timeout(JOURNAL_WAIT_MS);
  for (;;) {
    if (await checkHeld?.(row.terms.sellerNodeId, signal)) return false;
    try {
      await delay(JOURNAL_RETRY_MS, undefined, {
        signal: AbortSignal.any([signal, waiting]),
      });
    } catch (error: unknown) {
      if (signal.aborted) throw error;
      throw busy;
    }
    try {
      return await probe();
    } catch (error: unknown) {
      if (!heldHere(error, pool, row)) throw error;
      busy = error;
    }
  }
}
