import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import type { BatchStore } from './batch-session-store';
import type { BatchPaths } from './batch-session-types';
import {
  context,
  landedSettlement,
  observerState,
  type BatchObserverOptions,
} from './channel-reconcile-evidence-observer';
import { checkClosedSettlement } from './channel-reconcile-settlement';

async function closedOnChain(
  options: BatchObserverOptions,
  channelId: string,
  signal: AbortSignal,
) {
  const state = observerState(options);
  const current = await context(state, signal);
  await current.signatures();
  if (channelId !== current.record.channelId) return undefined;
  const observed = await landedSettlement(state, current);
  if (observed) checkClosedSettlement(observed, current.record);
  return observed;
}

export async function refundedOpeningProof(
  store: BatchStore,
  options: Pick<BatchObserverOptions, 'rpcUrl' | 'rpc'> & {
    reportRefundFailure?: () => void;
  },
  paths: BatchPaths,
  signal: AbortSignal,
): Promise<boolean> {
  const record = store.read();
  if (
    !record.channelId ||
    record.cumulativeAtomic !== '0' ||
    Object.keys(record.requests).length > 0
  )
    return false;
  const observed =
    record.settlement ??
    (await closedOnChain(
      {
        terms: record.terms,
        paths,
        rpcUrl: options.rpcUrl,
        rpc: options.rpc,
      },
      record.channelId,
      signal,
    ).catch(() => {
      signal.throwIfAborted();
      options.reportRefundFailure?.();
      return undefined;
    }));
  if (
    !observed ||
    observed.chargedAtomic !== '0' ||
    observed.refundedAtomic !== record.terms.depositAtomic
  )
    return false;
  if (record.settlement === null || record.state !== SESSION_STATES.CLOSED)
    await store.update((state) => {
      state.settlement = { ...observed };
      state.state = SESSION_STATES.CLOSED;
    });
  return true;
}
