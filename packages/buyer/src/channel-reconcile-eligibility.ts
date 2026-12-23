import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { bounded } from '@gyblos/node/operation';
import {
  inspectBatchPool,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { paidChannelEligibility } from './channel-eligibility';
import type {
  CredentialGate,
  ObserveChannel,
  ReconcileOpening,
} from './channel-reconcile-observer';

export interface ChannelReview {
  reconcileNow(seller: string, signal: AbortSignal): Promise<void>;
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
  const read = async () =>
    paidChannelEligibility(
      environment,
      {
        ...selection,
        credentialBlocked:
          selection.credentialBlocked ||
          (await bounded(keysBlocked(selection.nodeId), signal)),
      },
      now,
      observe,
      signal,
    );
  const found = await read();
  if (!closed || found.blocker !== SESSION_CODES.CLOSED) return found;
  await bounded(closed.reconcileNow(selection.nodeId, signal), signal).catch(
    () => signal.throwIfAborted(),
  );
  return read();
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
