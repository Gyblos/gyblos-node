import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  batchPoolPathsIn,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import { bounded } from '@gyblos/node/operation';
import { timedRpcFetch } from '@gyblos/node/request-timing';
import { REQUEST_TIMING } from '@gyblos/node/request-timing-constants';
import { createBuyerObservationRpc } from '@gyblos/payments-upto';
import {
  BATCH_CHANNEL_STATUS,
  batchSessionObserver,
  inspectBatchPool,
  poolFundingPending,
  proveUnsentBatchOpening,
  type BatchPoolEntry,
  type UnsentOpeningFlights,
} from '@gyblos/payments-upto/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';
import {
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
} from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  diagnosticCause,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';
import { PrivateFileError } from '@gyblos/runtime/private-file';
import { timedStep } from '@gyblos/runtime/request-timing';

import { paidChannelEligibility } from './channel-eligibility';
import {
  heldHere,
  heldJournal,
  type CheckHeld,
} from './channel-reconcile-journal';
import { observeReusing, openReuseWindow } from './channel-reuse';
import {
  BUYER_OPENING_RECONCILE,
  BUYER_OPENING_RECONCILE_DIAGNOSTICS,
} from './constants';
import { errorDiagnostic } from './diagnostics';

export type CredentialGate = () => Promise<boolean>;

interface OpeningProbeSelection {
  nodeId?: string;
  activeRequest?: (id: string, seller: string) => boolean;
  retiredSellerIds?: ReadonlySet<string>;
  keysBlocked?: CredentialGate;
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
  requestId: string | null,
) => Promise<boolean>;

function releaseOpeningVia(holder: {
  releaseOpening?: ReleaseOpening;
}): ReleaseOpening {
  return async (sellerNodeId, channelId, requestId) =>
    (await holder.releaseOpening?.(sellerNodeId, channelId, requestId)) ===
    true;
}

export type ReleaseHeld = (
  sellerNodeId: string,
  signal: AbortSignal,
) => Promise<boolean>;

function releaseHeldVia(holder: {
  releaseHeldOpening?: ReleaseHeld;
}): ReleaseHeld {
  return async (sellerNodeId, signal) =>
    (await holder
      .releaseHeldOpening?.(sellerNodeId, signal)
      .catch(() => false)) === true;
}

export type { CheckHeld } from './channel-reconcile-journal';

function checkHeldVia(holder: { checkHeldOpening?: CheckHeld }): CheckHeld {
  return async (sellerNodeId, signal) =>
    (await holder
      .checkHeldOpening?.(sellerNodeId, signal)
      .catch(() => false)) === true;
}

function unsentOpeningFlights(holder: {
  unsentOpenings?: UnsentOpeningFlights;
}): UnsentOpeningFlights {
  holder.unsentOpenings ??= new Map();
  return holder.unsentOpenings;
}

function unrequestedOpening(row: BatchPoolEntry): boolean {
  return (
    row.requestId === null &&
    !row.uncertain &&
    row.stored?.openingPending === true &&
    row.stored.notCreated !== true
  );
}

function openingProbeable(
  row: BatchPoolEntry,
  selection: OpeningProbeSelection,
  retired?: () => ReadonlySet<string>,
): boolean {
  const seller = row.terms.sellerNodeId;
  return (
    row.stored !== undefined &&
    (poolFundingPending(row) || unrequestedOpening(row)) &&
    (row.stored.openingPending === true || row.stored.notCreated === true) &&
    !(
      row.requestId !== null &&
      selection.activeRequest?.(row.requestId, seller) === true
    ) &&
    !selection.retiredSellerIds?.has(seller) &&
    !retired?.().has(seller)
  );
}

function selectedSellerFirst(
  entries: BatchPoolEntry[],
  nodeId: string | undefined,
): BatchPoolEntry[] {
  const selected = (row: BatchPoolEntry) => row.terms.sellerNodeId === nodeId;
  return [
    ...entries.filter(selected),
    ...entries.filter((row) => !selected(row)),
  ];
}

interface ReconcileOptions {
  rpcUrl: string;
  release: ReleaseOpening;
  releaseHeld?: ReleaseHeld;
  checkHeld?: CheckHeld;
  diagnostics?: DiagnosticSink;
  rpc?: Parameters<typeof proveUnsentBatchOpening>[0]['rpc'];
  flights: UnsentOpeningFlights;
  retired?: () => ReadonlySet<string>;
  budgetMs?: number;
}

async function probeRow(
  options: ReconcileOptions,
  diagnostics: ReturnType<typeof createDiagnostics>,
  pool: BatchPoolPaths,
  row: BatchPoolEntry,
  signal: AbortSignal,
  keysBlocked?: CredentialGate,
): Promise<boolean> {
  const probe = () =>
    proveUnsentBatchOpening(
      {
        pool,
        row,
        now: Date.now,
        rpcUrl: options.rpcUrl,
        rpc: options.rpc,
        flights: options.flights,
        reportRefundFailure: () =>
          openingFailure(
            diagnostics,
            new PaymentSessionError(SESSION_CODES.UNVERIFIED),
          ),
        release: async (channelId) => {
          signal.throwIfAborted();
          const released = await options.release(
            row.terms.sellerNodeId,
            channelId,
            row.requestId,
          );
          if (released)
            diagnostics.start().report({
              phase: BUYER_OPENING_RECONCILE_DIAGNOSTICS.phases.RECONCILE,
              code: SESSION_CODES.OPENING_ABSENT,
              outcome: DIAGNOSTIC_OUTCOMES.SUCCESS,
              level: DIAGNOSTIC_LEVELS.DEBUG,
            });
          return released;
        },
      },
      signal,
    );
  try {
    return await probe();
  } catch (error: unknown) {
    if (signal.aborted || (await keysBlocked?.()) === true) throw error;
    const freed =
      (await options.releaseHeld?.(row.terms.sellerNodeId, signal)) === true;
    if (!freed && heldHere(error, pool, row) && !signal.aborted)
      return heldJournal({
        row,
        pool,
        signal,
        checkHeld: options.checkHeld,
        keysBlocked,
        probe,
        busy: error,
      });
    if (!freed || signal.aborted || (await keysBlocked?.()) === true)
      throw error;
    return probe();
  }
}

function openingDiagnostics(sink: DiagnosticSink | undefined) {
  const { component, operation, phases, codes } =
    BUYER_OPENING_RECONCILE_DIAGNOSTICS;
  return createDiagnostics({
    component,
    operation,
    phases: Object.values(phases),
    codes,
    level: DIAGNOSTIC_LEVELS.DEBUG,
    sink,
  });
}

function openingFailure(
  diagnostics: ReturnType<typeof openingDiagnostics>,
  error: unknown,
) {
  diagnostics.start().report({
    phase: BUYER_OPENING_RECONCILE_DIAGNOSTICS.phases.RECONCILE,
    code:
      error instanceof PaymentSessionError || error instanceof PrivateFileError
        ? error.code
        : errorDiagnostic(error),
    outcome: DIAGNOSTIC_OUTCOMES.FAILURE,
    cause: diagnosticCause(error),
  });
}

export function reportOpeningFailure(sink: DiagnosticSink | undefined) {
  const diagnostics = openingDiagnostics(sink);
  return (error: unknown) => openingFailure(diagnostics, error);
}

export function reconcileOpeningAt(
  options: ReconcileOptions,
): ReconcileOpening {
  const diagnostics = openingDiagnostics(options.diagnostics);
  const reconcileDiagnosed = (
    pool: BatchPoolPaths,
    row: BatchPoolEntry,
    signal: AbortSignal,
    keysBlocked?: CredentialGate,
  ) =>
    probeRow(options, diagnostics, pool, row, signal, keysBlocked).catch(
      (error: unknown) => {
        if (!signal.aborted) openingFailure(diagnostics, error);
        throw error;
      },
    );
  return async (pool, entries, selection, signal) => {
    const pass = AbortSignal.any([
      signal,
      AbortSignal.timeout(options.budgetMs ?? BUYER_OPENING_RECONCILE.budgetMs),
    ]);
    let released = false;
    for (const row of selectedSellerFirst(entries, selection.nodeId)) {
      if (pass.aborted || (await selection.keysBlocked?.()) === true) break;
      if (pass.aborted) break;
      if (openingProbeable(row, selection, options.retired))
        released =
          (await bounded(
            reconcileDiagnosed(pool, row, pass, selection.keysBlocked),
            pass,
          ).catch(() => false)) || released;
    }
    return released;
  };
}

export function openingReconcilerFor(
  holder: {
    releaseOpening?: ReleaseOpening;
    releaseHeldOpening?: ReleaseHeld;
    checkHeldOpening?: CheckHeld;
    unsentOpenings?: UnsentOpeningFlights;
  },
  options: Omit<
    ReconcileOptions,
    'release' | 'releaseHeld' | 'checkHeld' | 'flights'
  >,
): ReconcileOpening {
  return reconcileOpeningAt({
    ...options,
    release: releaseOpeningVia(holder),
    releaseHeld: releaseHeldVia(holder),
    checkHeld: checkHeldVia(holder),
    flights: unsentOpeningFlights(holder),
  });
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
const openReads = openReuseWindow();
export { observeReusing, openReuseWindow } from './channel-reuse';
export function observeChannelAt(rpcUrl: string): ObserveChannel {
  const observers = new Map<string, ReturnType<typeof batchSessionObserver>>();
  return async (paths, terms, channelId, signal) => {
    const key = [rpcUrl, paths.state, channelId, canonicalJson(terms)].join(
      '\0',
    );
    let observer = observers.get(key);
    if (!observer) {
      if (observers.size >= BATCH_SESSION_DEFAULTS.maxSessions) {
        const oldest = observers.keys().next();
        if (!oldest.done) observers.delete(oldest.value);
      }
      observer = batchSessionObserver({
        paths,
        terms,
        rpcUrl,
        rpc: createBuyerObservationRpc(rpcUrl, timedRpcFetch(globalThis.fetch)),
      });
      observers.set(key, observer);
    }
    return timedStep({ phase: REQUEST_TIMING.phases.CHANNEL_CHECK }, () =>
      observeReusing(openReads, key, observer, channelId, signal),
    );
  };
}

export function credentialGateFor(state: {
  keysBlocked?: () => Promise<boolean>;
}): CredentialGate {
  return async () =>
    (state.keysBlocked ? await state.keysBlocked() : true) === true;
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
export async function reconciledEligibility(
  environment: Parameters<typeof paidChannelEligibility>[0],
  selection: Parameters<typeof paidChannelEligibility>[1],
  now: Parameters<typeof paidChannelEligibility>[2],
  observe: ObserveChannel,
  signal: AbortSignal,
  reconcile: ReconcileOpening | undefined,
  keysBlocked: CredentialGate,
): ReturnType<typeof paidChannelEligibility> {
  if (
    reconcile &&
    !(await keysBlocked()) &&
    (!selection.pinnedNodeId || selection.pinnedNodeId === selection.nodeId)
  ) {
    const pool = batchPoolPathsIn(environment);
    const entries = await bounded(
      inspectBatchPool(pool, { includeLegacy: true }),
      signal,
    ).catch(() => undefined);
    if (entries)
      await reconcile(pool, entries, { ...selection, keysBlocked }, signal);
  }
  return paidChannelEligibility(
    environment,
    { ...selection, credentialBlocked: await keysBlocked() },
    now,
    observe,
    signal,
  );
}
