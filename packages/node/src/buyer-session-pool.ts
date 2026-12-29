// Bounded routing across independently persisted seller sessions; the private catalog owns all budget credit.
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { requiresAgentLimits } from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { controlInteger } from '@gyblos/protocol/control-validation';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import {
  channelTurnAuthority,
  prepareOpening,
  recountForModel,
  UnsentChannelRequestError,
  unsentQuestion,
  verifyUnsentPoolQuote,
} from './buyer-channel-prepare';
import { connectionLost, remoteBusy } from './buyer-paid-error';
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
import {
  closedBeforeQuestion,
  closedChannelError,
  finishPreviousClose,
} from './session-pool-closed';
import {
  checkBilling,
  checkDoubt,
  doubtfulSellers,
  followDoubts,
  settleDoubt,
  unproven,
} from './session-pool-doubt';
import {
  awaitsDeposit,
  catalog,
  maintained,
  manager,
  previousLanded,
  releaseUnsent,
  resolveUnsent,
  resolveUnsentQuestion,
  type Options,
  type PoolState,
} from './session-pool-state';
import { poolTerms } from './session-pool-terms';

async function execute<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  input: FreeExecutionBuildInput,
  signal: AbortSignal,
  lease: PoolLease,
  onDelta?: (text: string, reasoning?: boolean) => Promise<void>,
) {
  const extended = requiresAgentLimits(
    (await recountForModel(state.options, quote, input)).input,
  );
  await state.options.verify(quote, signal);
  await checkPoolInterrupted(
    state.options.inspect(),
    input,
    state.options.credentialId?.(quote.offer.requestId),
    signal,
    state.admission.ownsRequest,
  );
  await finishPreviousClose(state, quote, signal);
  const { terms, fresh, quoted, openingHeld } = await poolTerms(
    state,
    quote,
    signal,
    state.options.idleSellers?.(quote.offer.requestId)?.size !== 0,
  );
  const authority = channelTurnAuthority(
    state.options.authorizeRequest,
    quote,
    signal,
  );
  const preparation = fresh
    ? await prepareOpening(
        { ...state.options, openingHeld },
        quote,
        terms,
        signal,
        extended,
        authority.start,
      )
    : undefined;
  const entry = await state.admission.serial(async () => {
    await checkDoubt(state, quote.offer.nodeId);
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
    await pool
      .begin(terms.sellerNodeId, quote.offer.requestId)
      .catch(closedBeforeQuestion(terms.sellerNodeId));
    lease.registered = true;
    return entry;
  });
  const result = await manager(state, entry, preparation).execute(
    quote,
    input,
    signal,
    onDelta,
  );
  const { sellerNodeId } = entry.terms;
  const settled = await catalog(state)
    .then((pool) => pool.resolve(sellerNodeId))
    .catch(() => false);
  if (!settled) await doubt(state, sellerNodeId);
  return result;
}
async function doubt<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  id: string,
) {
  state.admission.uncertain(id);
  await state.admission
    .serial(async () => {
      await (await catalog(state)).resolve(id);
    })
    .catch(() => undefined);
}
async function recordOwnerClose<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  signal: AbortSignal,
  nodeId?: string,
) {
  const doubtful = (await state.options.inspect()).filter((entry) => {
    const { sellerNodeId } = entry.terms;
    return (
      (nodeId ?? sellerNodeId) === sellerNodeId &&
      unproven(entry) &&
      (entry.stored?.recoverable ||
        (entry.stored?.snapshot.cumulativeAtomic ?? '0') !== '0') &&
      !state.admission.ownsRequest(entry.requestId, sellerNodeId)
    );
  });
  await Promise.all(
    doubtful.map((entry) => manager(state, entry).closedByOwner(signal)),
  );
  return doubtful.length > 0;
}
async function closeChannel<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  nodeId: string,
  signal: AbortSignal,
) {
  if (await recordOwnerClose(state, signal, nodeId))
    await bounded(settleDoubt(state, nodeId), signal);
  return maintained(state, signal, (ports) =>
    closeSeller(ports, nodeId, signal),
  );
}
function settleChannels<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  signal: AbortSignal,
) {
  return maintained(state, signal, async (ports) => {
    await recordOwnerClose(state, signal).catch(() => signal.throwIfAborted());
    const settled = await summarizePool(ports, signal, true);
    if (settled) return settled;
    const rows = await state.options.inspect();
    const closing = rows.some(
      ({ stored }) => stored?.snapshot.state === SESSION_STATES.CLOSING,
    );
    return rows.some(unproven) && !closing
      ? sessionFail(SESSION_CODES.UNVERIFIED)
      : undefined;
  });
}
async function run<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  input: FreeExecutionBuildInput,
  signal: AbortSignal,
  onDelta?: (text: string, reasoning?: boolean) => Promise<void>,
) {
  const id = quote.offer.nodeId;
  const { preparing } = state.admission;
  for (let first = preparing.get(id); first; first = preparing.get(id))
    await waitForPreparation(first, quote, state.options, signal);
  const lease = state.admission.enter(id, quote.offer.requestId);
  const current = AbortSignal.any([signal, state.lifetime.signal]);
  const said = async (error: unknown) => {
    await releaseUnsent(state.options, lease);
    return (await awaitsDeposit(state, id))
      ? error
      : unsentQuestion(id, error, current);
  };
  return state.admission.track(
    Promise.resolve().then(async () => {
      try {
        return await execute(state, quote, input, current, lease, onDelta);
      } catch (error) {
        lease.running = false;
        if (lease.registered) {
          if (
            (!lease.sent || error instanceof UnsentSellerBusyError) &&
            (await resolveUnsentQuestion(state, id, lease.requestId))
          ) {
            const cause =
              error instanceof UnsentChannelRequestError ? error.cause : error;
            const unreached = connectionLost(cause) && !current.aborted;
            if (remoteBusy(error) || unreached)
              throw new UnsentSellerBusyError(id, true, unreached);
            throw await said(
              await closedChannelError(state, quote, current, error),
            );
          }
          await doubt(state, id);
          throw error;
        }
        throw await said(error);
      } finally {
        state.admission.reserved.delete(id);
        state.admission.leave(id, lease);
        if (state.admission.isBlocked(id)) state.doubts?.add(id);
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
  state.admission.check(id);
  return state.admission.prepare(id, quote.offer.requestId, async () => {
    try {
      await state.options.verify(quote, signal);
      if (await previousLanded(state, quote, signal)) return false;
      await finishPreviousClose(state, quote, signal);
      const { terms, fresh, quoted, openingHeld } = await poolTerms(
        state,
        quote,
        signal,
        false,
      );
      if (!fresh) return false;
      if (
        opensNoChannel(state.options.policy) ||
        replacementNeedsConsent(state.options.policy)
      )
        return sessionFail(SESSION_CODES.REPLACEMENT_REQUIRED);
      try {
        const preparation = await prepareOpening(
          { ...state.options, openingHeld },
          quote,
          terms,
          signal,
          false,
          (work) => work(),
        );
        const entry = await state.admission.serial(async () => {
          await checkDoubt(state, id);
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
        if (!settled) state.admission.uncertain(id);
        throw error;
      }
    } finally {
      state.admission.reserved.delete(id);
      if (state.admission.isBlocked(id)) state.doubts?.add(id);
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
  const doubts = followDoubts(state);
  state.doubts = doubts;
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
    ) =>
      checkPoolInterrupted(
        options.inspect(),
        input,
        keyId,
        signal,
        state.admission.ownsRequest,
      ),
    ownsRequest: state.admission.ownsRequest,
    unresolved: (id: string) => settleDoubt(state, id),
    followDoubts: doubts.start,
    doubtful: () => doubtfulSellers(state),
    execute: (
      quote: SignedOfferV2,
      input: FreeExecutionBuildInput,
      signal: AbortSignal,
      onDelta?: (text: string, reasoning?: boolean) => Promise<void>,
    ) => run(state, quote, input, signal, onDelta),
    prepare: (quote: SignedOfferV2, signal: AbortSignal) =>
      state.admission.track(prepare(state, quote, signal)),
    reconcile: (signal: AbortSignal, sellerNodeId?: string) =>
      maintained(
        state,
        signal,
        (ports) => summarizePool(ports, signal, false, sellerNodeId),
        sellerNodeId,
      ),
    settle: (signal: AbortSignal) => settleChannels(state, signal),
    closeChannel: (nodeId: string, signal: AbortSignal) =>
      closeChannel(state, nodeId, signal),
    close: () => (state.closing ??= closePool(state)),
  });
}
