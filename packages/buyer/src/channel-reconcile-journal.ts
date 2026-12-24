import { setTimeout as delay } from 'node:timers/promises';

import {
  batchPoolChannelPaths,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import { ownJournal } from '@gyblos/node/buyer-pool-return';
import { bounded } from '@gyblos/node/operation';
import {
  inspectBatchPool,
  inspectBatchSession,
  poolFundingPending,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import { heldInProcess, PrivateFileError } from '@gyblos/runtime/private-file';

const JOURNAL_RETRY_MS = 50;
const JOURNAL_WAIT_MS = 2_000;

export type CheckHeld = (
  sellerNodeId: string,
  signal: AbortSignal,
) => Promise<boolean>;

export function unusedChannel(row: BatchPoolEntry): boolean {
  const { stored } = row;
  return (
    row.requestId === null &&
    !row.uncertain &&
    stored?.snapshot.state === SESSION_STATES.OPEN &&
    stored.snapshot.cumulativeAtomic === '0' &&
    !stored.pending &&
    !stored.openingPending
  );
}

export function openingToProve(row: BatchPoolEntry, unused = false): boolean {
  if (unused) return unusedChannel(row);
  const { stored } = row;
  if (stored?.notCreated) return poolFundingPending(row);
  return (
    stored?.openingPending === true &&
    (poolFundingPending(row) || (row.requestId === null && !row.uncertain))
  );
}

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

interface JournalWait {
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

export async function priorChannel(pool: BatchPoolPaths, nodeId: string) {
  const prior = await inspectBatchSession(batchPoolChannelPaths(pool, nodeId));
  return prior?.snapshot.state === SESSION_STATES.CLOSED;
}

export async function readChannelRow(
  pool: BatchPoolPaths,
  nodeId: string,
  signal: AbortSignal,
) {
  const entries = await bounded(
    inspectBatchPool(pool, { includeLegacy: true }),
    signal,
  );
  const matching = entries.find((entry) => entry.terms.sellerNodeId === nodeId);
  const paths =
    matching && !matching.legacy
      ? batchPoolChannelPaths(pool, nodeId)
      : pool.legacy;
  const stored = matching
    ? matching.stored
    : await ownJournal(paths, nodeId, signal);

  return { pool, entries, matching, paths, stored };
}
