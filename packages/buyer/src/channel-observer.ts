import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { BatchPoolPaths } from '@gyblos/config/home-payments';
import { bounded } from '@gyblos/node/operation';
import {
  BATCH_CHANNEL_STATUS,
  batchSessionObserver,
  poolFundingPending,
  proveUnsentBatchOpening,
  type BatchPoolEntry,
  type UnsentOpeningFlights,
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

interface OpeningProbeSelection {
  activeRequest?: (id: string, seller: string) => boolean;
  retiredSellerIds?: ReadonlySet<string>;
}

export type ReconcileOpening = (
  pool: BatchPoolPaths,
  entries: BatchPoolEntry[],
  selection: OpeningProbeSelection,
  signal: AbortSignal,
) => Promise<boolean>;

export type ReleaseOpening = (
  sellerNodeId: string,
  channelId: string,
) => Promise<boolean>;

export function releaseOpeningVia(holder: {
  releaseOpening?: ReleaseOpening;
}): ReleaseOpening {
  return async (sellerNodeId, channelId) =>
    (await holder.releaseOpening?.(sellerNodeId, channelId)) === true;
}

export function unsentOpeningFlights(holder: {
  unsentOpenings?: UnsentOpeningFlights;
}): UnsentOpeningFlights {
  holder.unsentOpenings ??= new Map();
  return holder.unsentOpenings;
}

function openingProbeable(
  row: BatchPoolEntry,
  selection: OpeningProbeSelection,
  retired?: () => ReadonlySet<string>,
): boolean {
  const seller = row.terms.sellerNodeId;
  return (
    row.stored !== undefined &&
    poolFundingPending(row) &&
    (row.stored.openingPending === true || row.stored.notCreated === true) &&
    !(
      row.requestId !== null &&
      selection.activeRequest?.(row.requestId, seller) === true
    ) &&
    !selection.retiredSellerIds?.has(seller) &&
    !retired?.().has(seller) &&
    row.stored.retiredSellerNodeIds?.includes(seller) !== true
  );
}

export function reconcileOpeningAt(options: {
  rpcUrl: string;
  release: ReleaseOpening;
  diagnostics?: DiagnosticSink;
  rpc?: Parameters<typeof proveUnsentBatchOpening>[0]['rpc'];
  flights: UnsentOpeningFlights;
  retired?: () => ReadonlySet<string>;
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
  const reconcileRow = async (
    pool: BatchPoolPaths,
    row: BatchPoolEntry,
    signal: AbortSignal,
  ) => {
    const channelId = await proveUnsentBatchOpening(
      {
        pool,
        row,
        now: Date.now,
        rpcUrl: options.rpcUrl,
        rpc: options.rpc,
        flights: options.flights,
      },
      signal,
    );
    if (channelId === undefined) return false;
    signal.throwIfAborted();
    return options.release(row.terms.sellerNodeId, channelId);
  };
  const reconcileDiagnosed = (
    pool: BatchPoolPaths,
    row: BatchPoolEntry,
    signal: AbortSignal,
  ) =>
    reconcileRow(pool, row, signal).then(
      (released) => {
        if (released)
          operationDiagnostics.start().report({
            phase: phases.RECONCILE,
            code: SESSION_CODES.OPENING_ABSENT,
            outcome: DIAGNOSTIC_OUTCOMES.SUCCESS,
          });
        return released;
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
  return async (pool, entries, selection, signal) => {
    let released = false;
    for (const row of entries)
      if (openingProbeable(row, selection, options.retired))
        released =
          (await bounded(reconcileDiagnosed(pool, row, signal), signal).catch(
            () => false,
          )) || released;
    return released;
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
