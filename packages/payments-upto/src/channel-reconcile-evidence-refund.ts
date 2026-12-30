import {
  returnsDeposit,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { hasQuestions } from './batch-session-questions';
import type { BatchStore } from './batch-session-store';
import type { BatchPaths, BatchRecord } from './batch-session-types';
import {
  batchSessionObserver,
  type BatchObserverOptions,
} from './channel-reconcile-evidence-observer';
import { checkClosedSettlement } from './channel-reconcile-settlement';

async function closedOnChain(
  options: BatchObserverOptions,
  record: BatchRecord,
  signal: AbortSignal,
) {
  const observed = await batchSessionObserver({
    ...options,
    unreadRefund: true,
  }).settlement(record.channelId, signal);
  if (observed) checkClosedSettlement(observed, record);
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
    hasQuestions(record)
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
      record,
      signal,
    ).catch(() => {
      signal.throwIfAborted();
      options.reportRefundFailure?.();
      return undefined;
    }));
  if (observed && !record.settlement && observed.refundedAtomic === null)
    options.reportRefundFailure?.();
  if (!observed || !returnsDeposit(observed, record.terms.depositAtomic))
    return false;
  if (record.settlement === null || record.state !== SESSION_STATES.CLOSED)
    await store.update((state) => {
      state.settlement = { ...observed };
      state.state = SESSION_STATES.CLOSED;
    });
  return true;
}
