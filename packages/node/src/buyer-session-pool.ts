// Bounded routing across independently persisted seller sessions; the private catalog owns all budget credit.
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { channelAction } from '@gyblos/core/channel-reconcile';
import { CHANNEL_ACTIONS } from '@gyblos/core/constants';
import { recountSessionInput } from '@gyblos/core/session-input';
import {
  batchSessionTerminal,
  poolFundingPending,
} from '@gyblos/payments-upto/batch-session';
import { requiresAgentLimits } from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { controlInteger } from '@gyblos/protocol/control-validation';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';
import {
  BatchClientError,
  type BatchDestination,
} from '@gyblos/transport-iroh/batch-client';

import {
  channelTurnAuthority,
  prepareOpening,
  verifyUnsentPoolQuote,
} from './buyer-channel-prepare';
import {
  allocateFunded,
  checkPoolInterrupted,
  countedPool,
  createPoolAdmissions,
  type PoolLease,
} from './buyer-pool-admission';
import { closePool, closeSeller, summarizePool } from './buyer-pool-summary';
import { UnsentSellerBusyError } from './buyer-routing';
import { startChannelReconciliation } from './channel-reconcile-job-expiry';
import {
  poolResolver,
  withOpeningPorts,
} from './channel-reconcile-opening-ports';
import { waitForPreparation } from './opening-preparation';
import { bounded } from './operation';
import { opensNoChannel, replacementNeedsConsent } from './session-policy';
import { closedChannelError, finishPreviousClose } from './session-pool-closed';
import {
  catalog,
  maintained,
  manager,
  previousLanded,
  resolveUnsent,
  resolveUnsentQuestion,
  type Options,
  type PoolState,
} from './session-pool-state';
import { poolTerms } from './session-pool-terms';

function checkBilling<Remote extends BatchDestination>(
  { admission, options }: PoolState<Remote>,
  revision: number,
  signal: AbortSignal,
) {
  return admission.serial(async () => {
    signal.throwIfAborted();
    const rows = await bounded(options.inspect(), signal);
    signal.throwIfAborted();
    if (
      rows.some(
        (row) =>
          row.uncertain ||
          row.requestId !== null ||
          row.stored?.pending ||
          poolFundingPending(row),
      )
    )
      return sessionFail(admission.reason());
    if (admission.isBlocked()) {
      if (await bounded(options.unresolved(), signal))
        return sessionFail(admission.reason());
      signal.throwIfAborted();
      if (options.keysBlocked && (await bounded(options.keysBlocked(), signal)))
        return sessionFail(admission.reason());
      signal.throwIfAborted();
      if (admission.idle()) admission.block(false, revision);
    }
    admission.check();
  }, signal);
}
async function unresolved<Remote extends BatchDestination>(
  state: PoolState<Remote>,
) {
  const revision = state.admission.revision();
  if (await state.options.unresolved()) {
    state.admission.block(true);
    return true;
  }
  const entries = await state.options.inspect();
  if (entries.length === 0) return state.admission.block(false, revision);
  const pool = await catalog(state);
  let pending = false;
  const signal = AbortSignal.any([
    state.lifetime.signal,
    AbortSignal.timeout(BATCH_SESSION_DEFAULTS.operationMs),
  ]);
  for (const entry of await pool.list()) {
    signal.throwIfAborted();
    const owned = state.admission.leases.get(entry.terms.sellerNodeId);
    if (state.admission.ownsRequest(entry.requestId, entry.terms.sellerNodeId))
      continue;
    if (owned?.registered && !owned.running) {
      pending = true;
      continue;
    }
    if (batchSessionTerminal(entry.stored)) {
      await pool.resolve(entry.terms.sellerNodeId);
      continue;
    }
    if (entry.uncertain || entry.requestId !== null || entry.stored?.pending) {
      const action = channelAction(entry, state.options.now());
      if (action === CHANNEL_ACTIONS.RELEASE)
        await bounded(
          state.admission.releaseEnded(entry.terms.sellerNodeId),
          signal,
        );
      if (
        state.admission.touching(entry.terms.sellerNodeId) ||
        (entry.uncertain && action === CHANNEL_ACTIONS.RECOVER)
      )
        return state.admission.block(true);
      await state.admission.recover(async () => {
        await bounded(manager(state, entry).unresolved(), signal);
        if (entry.legacy && !entry.stored?.pending)
          await bounded(manager(state, entry).reconcile(signal), signal);
      });
      /* Original intent remains; only financial recovery or finality can clear it. */
      if (!(await pool.resolve(entry.terms.sellerNodeId))) pending = true;
      if (
        (await pool.list()).find(
          (candidate) =>
            candidate.terms.sellerNodeId === entry.terms.sellerNodeId,
        )?.stored?.pending
      )
        pending = true;
    }
  }
  return state.admission.block(pending, revision);
}
async function execute<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  input: FreeExecutionBuildInput,
  signal: AbortSignal,
  lease: PoolLease,
  onDelta?: (text: string) => Promise<void>,
) {
  const extended = requiresAgentLimits(
    recountSessionInput(quote, input, state.options.meter).input,
  );
  await state.options.verify(quote, signal);
  await checkPoolInterrupted(
    state.options.inspect(),
    input,
    state.options.credentialId?.(quote.offer.requestId),
    signal,
  );
  await finishPreviousClose(state, quote, signal);
  const { terms, fresh, quoted } = await poolTerms(
    state,
    quote,
    signal,
    unresolved,
  );
  const authority = channelTurnAuthority(
    state.options.authorizeRequest,
    quote,
    signal,
  );
  const preparation = fresh
    ? await prepareOpening(
        state.options,
        quote,
        terms,
        signal,
        extended,
        authority.start,
      )
    : undefined;
  const entry = await state.admission.serial(async () => {
    if (await unresolved(state)) return sessionFail(state.admission.reason());
    signal.throwIfAborted();
    await verifyUnsentPoolQuote(
      quote,
      quoted,
      state.options.endpoint.id().toString(),
      state.options.now(),
    );
    const pool = await countedPool(state.options, catalog(state), terms, fresh);
    const entry = await authority.start(() => allocateFunded(pool, terms));
    state.admission.reserved.delete(terms.sellerNodeId);
    signal.throwIfAborted();
    await pool.begin(terms.sellerNodeId, quote.offer.requestId);
    lease.registered = true;
    return entry;
  });
  const result = await manager(state, entry, preparation).execute(
    quote,
    input,
    signal,
    onDelta,
  );
  if (!(await (await catalog(state)).resolve(entry.terms.sellerNodeId)))
    return sessionFail(SESSION_CODES.UNVERIFIED);
  return result;
}
async function run<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  input: FreeExecutionBuildInput,
  signal: AbortSignal,
  onDelta?: (text: string) => Promise<void>,
) {
  const id = quote.offer.nodeId;
  const { preparing } = state.admission;
  for (let first = preparing.get(id); first; first = preparing.get(id))
    await waitForPreparation(first, quote, state.options, signal);
  const lease = state.admission.enter(id, quote.offer.requestId);
  const current = AbortSignal.any([
    signal,
    state.lifetime.signal,
    lease.controller.signal,
  ]);
  return state.admission.track(
    Promise.resolve().then(async () => {
      try {
        return await execute(state, quote, input, current, lease, onDelta);
      } catch (error) {
        lease.running = false;
        if (lease.registered) {
          if (
            !lease.sent &&
            (await resolveUnsentQuestion(state, id, lease.requestId))
          ) {
            if (
              error instanceof BatchClientError &&
              error.remote &&
              (error.code === SESSION_CODES.BUSY ||
                error.code === PAID_EXECUTION_CODES.BUSY)
            )
              throw new UnsentSellerBusyError(id, true);
            throw await closedChannelError(state, quote, current, error);
          }
          state.admission.uncertain();
          await state.admission
            .serial(async () => {
              await (await catalog(state)).resolve(id);
            })
            .catch(() => undefined);
        }
        throw error;
      } finally {
        state.admission.reserved.delete(id);
        state.admission.leave(id, lease);
      }
    }),
  );
}
async function prepare<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  caller: AbortSignal,
) {
  const id = quote.offer.nodeId;
  const signal = AbortSignal.any([caller, state.lifetime.signal]);
  state.admission.check();
  return state.admission.prepare(id, quote.offer.requestId, async () => {
    try {
      await state.options.verify(quote, signal);
      if (await previousLanded(state, quote, signal)) return false;
      await finishPreviousClose(state, quote, signal);
      const { terms, fresh, quoted } = await poolTerms(
        state,
        quote,
        signal,
        unresolved,
      );
      if (!fresh) return false;
      if (
        opensNoChannel(state.options.policy) ||
        replacementNeedsConsent(state.options.policy)
      )
        return sessionFail(SESSION_CODES.REPLACEMENT_REQUIRED);
      try {
        const preparation = await prepareOpening(
          state.options,
          quote,
          terms,
          signal,
          false,
          (work) => work(),
        );
        const entry = await state.admission.serial(async () => {
          if (await unresolved(state))
            return sessionFail(state.admission.reason());
          signal.throwIfAborted();
          await verifyUnsentPoolQuote(
            quote,
            quoted,
            state.options.endpoint.id().toString(),
            state.options.now(),
          );
          const pool = await countedPool(
            state.options,
            catalog(state),
            terms,
            true,
          );
          const allocated = await allocateFunded(pool, terms);
          state.admission.reserved.delete(id);
          await pool.begin(id, quote.offer.requestId);
          return allocated;
        });
        const host = manager(state, entry, preparation);
        await host.open(quote, signal);
        if (!(await (await catalog(state)).resolve(id, quote.offer.requestId)))
          return sessionFail(SESSION_CODES.UNVERIFIED);
        await host.recordLanded();
        return true;
      } catch (error) {
        const settled = await resolveUnsent(
          state,
          id,
          quote.offer.requestId,
        ).catch(() => false);
        if (!settled) state.admission.uncertain();
        throw error;
      }
    } finally {
      state.admission.reserved.delete(id);
    }
  });
}
export function createBuyerSessionPool<Remote extends BatchDestination>(
  options: Options<Remote>,
) {
  const state: PoolState<Remote> = {
    options,
    lifetime: new AbortController(),
    managers: new Map(),
    admission: createPoolAdmissions(),
    operationMs: controlInteger(
      options.operationMs ?? BATCH_SESSION_DEFAULTS.operationMs,
      1,
      BATCH_SESSION_DEFAULTS.operationMs,
    ),
  };
  const resolve = poolResolver(() => catalog(state), state.admission.resolving);
  state.reconciliation = startChannelReconciliation(
    {
      options,
      admission: state.admission,
      checkBilling: (revision, signal) => checkBilling(state, revision, signal),
      managers: state.managers,
      host: (entry) => manager(state, entry),
      resolve: (entry, signal) =>
        resolve(
          entry.terms.sellerNodeId,
          entry.stored?.snapshot.channelId,
          entry.requestId,
          signal,
        ),
      operationMs: state.operationMs,
    },
    state.lifetime.signal,
  );
  return withOpeningPorts(state.managers, () => catalog(state), resolve, {
    returnExpired: state.reconciliation.run,
    reconcileNow: state.reconciliation.reconcileNow,
    checkBeforeExternalExecution: state.admission.check,
    checkInterruptedQuestion: (
      input: FreeExecutionBuildInput,
      keyId: string | undefined,
      signal: AbortSignal,
    ) => checkPoolInterrupted(options.inspect(), input, keyId, signal),
    ownsRequest: state.admission.ownsRequest,
    unresolved: () => state.admission.serial(() => unresolved(state)),
    execute: (
      quote: SignedOfferV2,
      input: FreeExecutionBuildInput,
      signal: AbortSignal,
      onDelta?: (text: string) => Promise<void>,
    ) => run(state, quote, input, signal, onDelta),
    prepare: (quote: SignedOfferV2, signal: AbortSignal) =>
      state.admission.track(prepare(state, quote, signal)),
    reconcile: (signal: AbortSignal) =>
      maintained(state, signal, (ports) => summarizePool(ports, signal, false)),
    settle: (signal: AbortSignal) =>
      maintained(state, signal, (ports) => summarizePool(ports, signal, true)),
    closeChannel: (nodeId: string, signal: AbortSignal) =>
      maintained(state, signal, (ports) => closeSeller(ports, nodeId, signal)),
    close: () => (state.closing ??= closePool(state)),
  });
}
