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

export interface JournalWait {
  row: BatchPoolEntry;
  pool: BatchPoolPaths;
  signal: AbortSignal;
  checkHeld?: CheckHeld;
  keysBlocked?: () => Promise<boolean>;
  probe: () => Promise<boolean>;
  busy: unknown;
}

export async function heldJournal(wait: JournalWait): Promise<boolean> {
  const { row, pool, signal, checkHeld, keysBlocked, probe } = wait;
  const limit = AbortSignal.any([signal, AbortSignal.timeout(JOURNAL_WAIT_MS)]);
  let busy = wait.busy;
  for (;;) {
    if ((await keysBlocked?.()) === true) throw busy;
    if (await checkHeld?.(row.terms.sellerNodeId, limit)) return false;
    try {
      await delay(JOURNAL_RETRY_MS, undefined, { signal: limit });
    } catch (error: unknown) {
      if (signal.aborted) throw error;
      throw busy;
    }
    if ((await keysBlocked?.()) === true) throw busy;
    try {
      return await probe();
    } catch (error: unknown) {
      if (!heldHere(error, pool, row)) throw error;
      busy = error;
    }
  }
}
