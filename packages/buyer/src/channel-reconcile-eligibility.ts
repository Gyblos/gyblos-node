import {
  batchPoolPathsIn,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';
import { bounded } from '@gyblos/node/operation';
import {
  inspectBatchPool,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { paidChannelEligibility } from './channel-eligibility';
import { unusedChannel } from './channel-reconcile-journal';
import type {
  CredentialGate,
  ObserveChannel,
  ReconcileOpening,
} from './channel-reconcile-observer';
import { BUYER_OPENING_RECONCILE } from './constants';

export interface ChannelReview {
  reconcileNow(seller: string, signal: AbortSignal): Promise<void>;
}

async function unusedAbsent(
  pool: BatchPoolPaths,
  selection: Parameters<ReconcileOpening>[2],
  reconcile: ReconcileOpening,
  signal: AbortSignal,
) {
  if (signal.aborted) return false;
  const entries = await bounded(inspectBatchPool(pool), signal).catch(() => []);
  const row = entries.find(
    ({ terms }) => terms.sellerNodeId === selection.nodeId,
  );
  return (
    row !== undefined &&
    unusedChannel(row) &&
    reconcile(pool, [row], { ...selection, unused: true }, signal)
  );
}

export async function reviewedWithin(
  signal: AbortSignal,
  read: (signal: AbortSignal) => ReturnType<typeof paidChannelEligibility>,
  limitMs: number = BUYER_PAYMENT_REVIEW.deadlineMs,
) {
  const limit = AbortSignal.timeout(limitMs);
  const found = await read(AbortSignal.any([signal, limit]));
  return found.blocker === SESSION_CODES.STATUS_UNKNOWN &&
    limit.aborted &&
    !signal.aborted
    ? read(AbortSignal.any([signal, AbortSignal.timeout(limitMs)]))
    : found;
}

export async function reconciledEligibility(
  environment: Parameters<typeof paidChannelEligibility>[0],
  selection: Parameters<typeof paidChannelEligibility>[1],
  now: Parameters<typeof paidChannelEligibility>[2],
  observe: ObserveChannel,
  signal: AbortSignal,
  reconcile: ReconcileOpening | ChannelReview | undefined,
  keysBlocked: CredentialGate,
  closed?: ChannelReview,
): ReturnType<typeof paidChannelEligibility> {
  if (
    reconcile &&
    !selection.credentialBlocked &&
    !(await bounded(keysBlocked(selection.nodeId), signal)) &&
    (!selection.pinnedNodeId || selection.pinnedNodeId === selection.nodeId)
  ) {
    if (typeof reconcile !== 'function')
      await bounded(reconcile.reconcileNow(selection.nodeId, signal), signal);
    else {
      const pool = batchPoolPathsIn(environment);
      const entries = await bounded(
        inspectBatchPool(pool, { includeLegacy: true }),
        signal,
      ).catch(() => undefined);
      if (entries)
        await reconcile(pool, entries, { ...selection, keysBlocked }, signal);
    }
  }
  const read = async (current: AbortSignal) =>
    paidChannelEligibility(
      environment,
      {
        ...selection,
        credentialBlocked:
          selection.credentialBlocked ||
          (await bounded(keysBlocked(selection.nodeId), current)),
      },
      now,
      observe,
      current,
    );
  const found = await read(signal);
  if (
    found.blocker === SESSION_CODES.STATUS_UNKNOWN &&
    typeof reconcile === 'function' &&
    (await unusedAbsent(
      batchPoolPathsIn(environment),
      { ...selection, keysBlocked },
      reconcile,
      signal,
    ))
  )
    return read(signal);
  if (!closed || found.blocker !== SESSION_CODES.CLOSED) return found;
  const review = AbortSignal.any([
    signal,
    AbortSignal.timeout(BUYER_OPENING_RECONCILE.budgetMs),
  ]);
  try {
    await bounded(closed.reconcileNow(selection.nodeId, review), review);
    const reviewed = await bounded(read(review), review);
    if (reviewed.blocker !== SESSION_CODES.STATUS_UNKNOWN) return reviewed;
  } catch {
    const { reason } = signal;
    if (!(reason instanceof Error && reason.name === 'TimeoutError'))
      signal.throwIfAborted();
  }
  return found;
}

export function poolOpeningProbe(
  reconcile: ReconcileOpening,
  keysBlocked: CredentialGate,
) {
  return {
    keysBlocked,
    probeOpening: (row: BatchPoolEntry, signal: AbortSignal) =>
      reconcile(batchPoolPathsIn(process.env), [row], { keysBlocked }, signal),
  };
}
