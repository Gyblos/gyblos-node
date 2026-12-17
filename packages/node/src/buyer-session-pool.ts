// Bounded routing across independently persisted seller sessions; the private catalog owns all budget credit.
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { recountSessionInput } from '@gyblos/core/session-input';
import {
  batchSessionTerminal,
  type BatchBuyerPool,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import { requiresAgentLimits } from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { controlInteger } from '@gyblos/protocol/control-validation';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import {
  BatchClientError,
  type BatchDestination,
} from '@gyblos/transport-iroh/batch-client';

import {
  channelTurnAuthority,
  prepareOpening,
  UnsentChannelRequestError,
  verifyUnsentPoolQuote,
  type PreparedChannel,
} from './buyer-channel-prepare';
import {
  allocateFunded,
  checkPoolBudget,
  checkPoolInterrupted,
  countedPool,
  createPoolAdmissions,
  poolChannelBackend,
  sellerRow,
  type PoolLease,
} from './buyer-pool-admission';
import { startExpiryCheck, type ExpiryOptions } from './buyer-pool-expiry';
import { admitReturningSeller, returnableSeller } from './buyer-pool-return';
import { closePool, closeSeller, summarizePool } from './buyer-pool-summary';
import { UnsentSellerBusyError } from './buyer-routing';
import {
  createBuyerSessionManager,
  type BuyerSessionOptions,
} from './buyer-session';
import { openingWithRelease } from './idle-deposit-release';
import { withOpeningPorts } from './opening-ports';
import { bounded } from './operation';
import {
  newSessionTerms,
  opensNoChannel,
  replacementConfigured,
  replacementNeedsConsent,
} from './session-policy';

type Options<Remote extends BatchDestination> = Omit<
  BuyerSessionOptions<Remote>,
  'inspect' | 'backend'
> & {
  inspect(): Promise<BatchPoolEntry[]>;
  pool(): Promise<BatchBuyerPool>;
  withdrawExpired?: ExpiryOptions['withdrawExpired'];
  operationMs?: number;
};
export interface PoolState<Remote extends BatchDestination> {
  options: Options<Remote>;
  lifetime: AbortController;
  pool?: Promise<BatchBuyerPool>;
  managers: Map<string, ReturnType<typeof createBuyerSessionManager<Remote>>>;
  admission: ReturnType<typeof createPoolAdmissions>;
  closing?: Promise<void>;
  operationMs: number;
  expiry?: ReturnType<typeof startExpiryCheck>;
}
function catalog<Remote extends BatchDestination>(state: PoolState<Remote>) {
  if (!state.pool) {
    const current = state.options.pool();
    state.pool = current;
    void current.catch(() => {
      if (state.pool === current) state.pool = undefined;
    });
  }
  return bounded(state.pool, state.lifetime.signal);
}
function manager<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  entry: BatchPoolEntry,
  preparation?: PreparedChannel,
) {
  const id = entry.terms.sellerNodeId;
  let found = state.managers.get(id);
  if (!found) {
    found = createBuyerSessionManager({
      ...state.options,
      authorizeRequest: undefined,
      preparation,
      transport: {
        ...state.options.transport,
        beforeExecute: (request) => {
          state.admission.beforeExecute(id);
          state.options.transport?.beforeExecute?.(request);
        },
      },
      inspect: async () =>
        (await (await catalog(state)).list()).find(
          (entry) => entry.terms.sellerNodeId === id,
        )?.stored,
      backend: async () => poolChannelBackend(await catalog(state), id),
    });
    state.managers.set(id, found);
  }
  return found;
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
      if (state.admission.touched(entry)) return state.admission.block(true);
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
function poolTerms<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
) {
  return state.admission.serial(async () => {
    if (await unresolved(state)) return sessionFail(state.admission.reason());
    signal.throwIfAborted();
    const pool = await catalog(state);
    const existing = await sellerRow(pool, quote, state);
    const stored = existing?.stored;
    const retired =
      state.options.retired?.(stored?.snapshot.channelId ?? '') === true;
    const fresh =
      !existing ||
      !!stored?.notCreated ||
      !!stored?.openingReturned ||
      (!retired &&
        returnableSeller(existing) &&
        (await admitReturningSeller(state.options, quote, state.managers)));
    if (
      existing &&
      stored?.openingPending &&
      !fresh &&
      state.options.now() >= existing.terms.expiresAt
    )
      await manager(state, existing).checkOpening(signal);
    const renewing =
      (retired || stored?.settledPartial === true) &&
      replacementConfigured(state.options.policy);
    const proposed =
      fresh && !renewing
        ? await openingWithRelease(state, pool, quote, signal, manager)
        : newSessionTerms(quote, state.options.policy, state.options.now());
    const terms = fresh ? proposed : existing.terms;
    const quoted = renewing ? proposed : terms;
    await verifyUnsentPoolQuote(
      quote,
      quoted,
      state.options.endpoint.id().toString(),
      state.options.now(),
    );
    if (
      !renewing &&
      (((batchSessionTerminal(stored) || retired) && !fresh) ||
        (state.options.now() >= terms.expiresAt && !stored?.openingPending))
    ) {
      const cause = new PaymentSessionError(SESSION_CODES.CLOSED);
      throw new UnsentChannelRequestError(terms.sellerNodeId, cause);
    }
    await checkPoolBudget(
      state.options.policy,
      pool,
      fresh ? undefined : existing,
      terms,
      signal,
    );
    return { terms, fresh, quoted };
  }, signal);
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
  const { terms, fresh, quoted } = await poolTerms(state, quote, signal);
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
function maintained<Remote extends BatchDestination, T>(
  state: PoolState<Remote>,
  signal: AbortSignal,
  run: (ports: Parameters<typeof summarizePool>[0]) => Promise<T>,
) {
  const ports: Parameters<typeof summarizePool>[0] = {
    ...state.options,
    pool: () => catalog(state),
    host: (entry) => manager(state, entry),
    touch: state.admission.touch,
    lifetime: state.lifetime.signal,
    operationMs: state.operationMs,
  };
  return state.admission.maintain(() => run(ports), signal);
}
async function run<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  input: FreeExecutionBuildInput,
  signal: AbortSignal,
  onDelta?: (text: string) => Promise<void>,
) {
  const id = quote.offer.nodeId;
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
            (await state.admission.serial(async () =>
              (await catalog(state)).resolve(id, lease.requestId),
            ))
          ) {
            if (
              error instanceof BatchClientError &&
              error.remote &&
              (error.code === SESSION_CODES.BUSY ||
                error.code === PAID_EXECUTION_CODES.BUSY)
            )
              throw new UnsentSellerBusyError(id, true);
            throw error;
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
  signal: AbortSignal,
) {
  const id = quote.offer.nodeId;
  state.admission.check();
  return state.admission.touch(id, async () => {
    try {
      await state.options.verify(quote, signal);
      const existing = (await (await catalog(state)).list()).find(
        (entry) => entry.terms.sellerNodeId === id,
      );
      if (existing?.stored?.openingPending)
        await manager(state, existing).checkOpening(signal);
      const { terms, fresh, quoted } = await poolTerms(state, quote, signal);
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
          await pool.begin(id, quote.offer.requestId);
          return allocated;
        });
        await manager(state, entry, preparation).open(quote, signal);
        if (!(await (await catalog(state)).resolve(id, quote.offer.requestId)))
          return sessionFail(SESSION_CODES.UNVERIFIED);
        return true;
      } catch (error) {
        const settled = await state.admission
          .serial(async () =>
            (await catalog(state)).resolve(id, quote.offer.requestId),
          )
          .catch(() => false);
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
  state.expiry = startExpiryCheck(
    {
      options,
      admission: state.admission,
      managers: state.managers,
      host: (entry) => manager(state, entry),
      resolve: async (id) => (await catalog(state)).resolve(id),
      operationMs: state.operationMs,
    },
    state.lifetime.signal,
  );
  return withOpeningPorts(state.managers, () => catalog(state), {
    returnExpired: state.expiry.run,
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
