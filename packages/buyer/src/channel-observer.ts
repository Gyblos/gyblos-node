import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { BatchPoolPaths } from '@gyblos/config/home-payments';
import { bounded } from '@gyblos/node/operation';
import {
  BATCH_CHANNEL_STATUS,
  batchSessionObserver,
  reconcileUnsentBatchOpening,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import { PROTOCOL_ERROR_CODES } from '@gyblos/protocol/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
  type PaymentSessionTerms,
  type SESSION_STATES,
} from '@gyblos/protocol/payment-session';
import { DIAGNOSTIC_OUTCOMES } from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  diagnosticCause,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import {
  BUYER_OPENING_RECONCILE_DIAGNOSTICS,
  ERROR_DIAGNOSTICS,
} from './constants';
import { errorDiagnostic } from './diagnostics';

export type ReconcileOpening = (
  pool: BatchPoolPaths,
  entries: BatchPoolEntry[],
  signal: AbortSignal,
) => Promise<boolean>;

export function reconcileOpeningAt(options: {
  rpcUrl: string;
  diagnostics?: DiagnosticSink;
  rpc?: Parameters<typeof reconcileUnsentBatchOpening>[0]['rpc'];
}): ReconcileOpening {
  const { component, operation, phases } = BUYER_OPENING_RECONCILE_DIAGNOSTICS;
  const operationDiagnostics = createDiagnostics({
    component,
    operation,
    phases: Object.values(phases),
    codes: [
      ...Object.values(PROTOCOL_ERROR_CODES),
      ...Object.values(ERROR_DIAGNOSTICS),
      ...Object.values(SESSION_CODES),
    ],
    sink: options.diagnostics,
  });
  const reconcileRow = (
    pool: BatchPoolPaths,
    row: BatchPoolEntry,
    signal: AbortSignal,
  ) =>
    reconcileUnsentBatchOpening(
      {
        pool,
        row,
        now: Date.now,
        rpcUrl: options.rpcUrl,
        rpc: options.rpc,
      },
      signal,
    ).then(
      (absent) => {
        if (absent)
          operationDiagnostics.start().report({
            phase: phases.RECONCILE,
            code: SESSION_CODES.OPENING_ABSENT,
            outcome: DIAGNOSTIC_OUTCOMES.SUCCESS,
          });
        return absent;
      },
      (error: unknown) => {
        if (!signal.aborted)
          operationDiagnostics.start().report({
            phase: phases.RECONCILE,
            code:
              error instanceof PaymentSessionError
                ? error.code
                : errorDiagnostic(error),
            outcome: DIAGNOSTIC_OUTCOMES.FAILURE,
            cause: diagnosticCause(error),
          });
        throw error;
      },
    );
  return async (pool, entries, signal) => {
    let proven = false;
    for (const row of entries)
      if (row.stored?.openingPending && !row.stored.notCreated)
        proven =
          (await bounded(reconcileRow(pool, row, signal), signal).catch(
            () => false,
          )) || proven;
    return proven;
  };
}

export type ObserveChannel = (
  paths: BatchPoolPaths['legacy'],
  terms: PaymentSessionTerms,
  channelId: string,
  signal: AbortSignal,
) => Promise<
  | typeof SESSION_STATES.OPEN
  | typeof SESSION_STATES.CLOSED
  | typeof BATCH_CHANNEL_STATUS.ADVANCED
>;
export function observeChannelAt(rpcUrl: string): ObserveChannel {
  const observers = new Map<string, ReturnType<typeof batchSessionObserver>>();
  return (paths, terms, channelId, signal) => {
    const key = [paths.state, channelId, canonicalJson(terms)].join('\0');
    let observer = observers.get(key);
    if (!observer) {
      if (observers.size >= BATCH_SESSION_DEFAULTS.maxSessions) {
        const oldest = observers.keys().next();
        if (!oldest.done) observers.delete(oldest.value);
      }
      observer = batchSessionObserver({ paths, terms, rpcUrl });
      observers.set(key, observer);
    }
    return observer.status(channelId, signal);
  };
}
