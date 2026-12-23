import {
  batchPoolPathsIn,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import { bounded } from '@gyblos/node/operation';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { paidChannelEligibility } from './channel-eligibility';
import { unusedChannel } from './channel-reconcile-journal';
import type {
  CredentialGate,
  ObserveChannel,
  ReconcileOpening,
} from './channel-reconcile-observer';

interface ChannelReview {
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

export async function reconciledEligibility(
  environment: Parameters<typeof paidChannelEligibility>[0],
  selection: Parameters<typeof paidChannelEligibility>[1],
  now: Parameters<typeof paidChannelEligibility>[2],
  observe: ObserveChannel,
  signal: AbortSignal,
  reconcile: ReconcileOpening | ChannelReview | undefined,
  keysBlocked: CredentialGate,
): ReturnType<typeof paidChannelEligibility> {
  if (
    reconcile &&
    !selection.credentialBlocked &&
    !(await bounded(keysBlocked(), signal)) &&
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
  const eligibility = async () =>
    paidChannelEligibility(
      environment,
      {
        ...selection,
        credentialBlocked:
          selection.credentialBlocked || (await bounded(keysBlocked(), signal)),
      },
      now,
      observe,
      signal,
    );
  const result = await eligibility();
  return result.blocker === SESSION_CODES.STATUS_UNKNOWN &&
    typeof reconcile === 'function' &&
    (await unusedAbsent(
      batchPoolPathsIn(environment),
      { ...selection, keysBlocked },
      reconcile,
      signal,
    ))
    ? eligibility()
    : result;
}
