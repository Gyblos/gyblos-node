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
  SESSION_STATES,
  sessionFail,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';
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
import { UnsentBalanceFreeingError } from './buyer-paid-error';
import {
  allocateFunded,
  checkChannelCount,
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
import { BUYER_IDLE_DEPOSIT_DIAGNOSTICS } from './constants';
import { withOpeningPorts } from './opening-ports';
import { bounded } from './operation';
import {
  mayFreeIdleDeposits,
  newSessionTerms,
  openingTerms,
  poolDepositLimit,
  replacementConfigured,
  type BuyerSessionPolicy,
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
    reconcile: (signal: AbortSignal) =>
      maintained(state, signal, (ports) => summarizePool(ports, signal, false)),
    settle: (signal: AbortSignal) =>
      maintained(state, signal, (ports) => summarizePool(ports, signal, true)),
    closeChannel: (nodeId: string, signal: AbortSignal) =>
      maintained(state, signal, (ports) => closeSeller(ports, nodeId, signal)),
    close: () => (state.closing ??= closePool(state)),
  });
}

type SummaryPorts = Parameters<typeof summarizePool>[0];
type IdleCode =
  (typeof BUYER_IDLE_DEPOSIT_DIAGNOSTICS.codes)[keyof typeof BUYER_IDLE_DEPOSIT_DIAGNOSTICS.codes];

export interface IdleObserveOps {
  touch: SummaryPorts['touch'];
  observe(entry: BatchPoolEntry): Promise<unknown>;
  resolve(entry: BatchPoolEntry): Promise<unknown>;
}

export async function observeIdle(
  ops: IdleObserveOps,
  entry: BatchPoolEntry,
): Promise<boolean> {
  return ops.touch(entry.terms.sellerNodeId, async () => {
    if ((await ops.observe(entry)) === undefined) return false;
    await ops.resolve(entry);
    return true;
  });
}

export async function checkFreeingLimits(
  policy: Pick<
    BuyerSessionPolicy,
    'depositAtomic' | 'maxChannels' | 'renewalBudgetAtomic'
  >,
  pool: Pick<BatchBuyerPool, 'budget' | 'list'>,
  plan: readonly BatchPoolEntry[],
  nodeId: string,
) {
  await checkChannelCount(policy, pool, nodeId);
  const { committedAtomic, availableAtomic } = await pool.budget();
  const freed = plan.reduce(
    (total, entry) => total + BigInt(entry.terms.depositAtomic),
    0n,
  );
  const deposit = BigInt(policy.depositAtomic);
  const limit = poolDepositLimit(policy);
  if (
    (availableAtomic !== null && BigInt(availableAtomic) + freed < deposit) ||
    (limit !== undefined &&
      BigInt(committedAtomic) - freed + deposit > BigInt(limit))
  )
    throw new UnsentChannelLimitError(nodeId);
}

export function openingWithRelease<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  pool: BatchBuyerPool,
  quote: SignedOfferV2,
  signal: AbortSignal,
  manager: (
    state: PoolState<Remote>,
    entry: BatchPoolEntry,
  ) => ReturnType<SummaryPorts['host']>,
) {
  const ports: SummaryPorts = {
    ...state.options,
    pool: async () => pool,
    host: (entry) => manager(state, entry),
    touch: state.admission.touch,
    lifetime: state.lifetime.signal,
    operationMs: state.operationMs,
  };
  return openingTerms(
    state,
    pool,
    quote,
    signal,
    mayFreeIdleDeposits(state.options.policy) &&
      state.options.freeIdle?.(quote.offer.nodeId) !== false
      ? releaser(state, pool, quote, signal, ports)
      : undefined,
  );
}

function releaser<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  pool: BatchBuyerPool,
  quote: SignedOfferV2,
  signal: AbortSignal,
  ports: SummaryPorts,
) {
  return async (available: bigint, target: bigint) => {
    const now = state.options.now();
    await verifyUnsentPoolQuote(
      quote,
      newSessionTerms(quote, state.options.policy, now),
      state.options.endpoint.id().toString(),
      now,
    );
    const sellerNodeId = quote.offer.nodeId;
    const candidates = idleOpenChannels(await pool.list(), {
      sellerNodeId,
      now,
      busy: (id) =>
        state.admission.leases.has(id) || state.admission.touching(id),
      retired: (channelId) => state.options.retired?.(channelId) === true,
    });
    return freeIdleDeposits({
      sellerNodeId,
      candidates,
      available,
      target,
      signal,
      observe: (entry) =>
        observeIdle(
          {
            touch: ports.touch,
            observe: (candidate) =>
              ports
                .host(candidate)
                .reconcile(
                  AbortSignal.any([
                    signal,
                    AbortSignal.timeout(BATCH_SESSION_DEFAULTS.closeMs),
                  ]),
                ),
            resolve: async (candidate) =>
              (await ports.pool()).resolve(
                candidate.terms.sellerNodeId,
                undefined,
                candidate.stored?.snapshot.channelId,
                null,
              ),
          },
          entry,
        ),
      check: (plan) =>
        checkFreeingLimits(state.options.policy, pool, plan, sellerNodeId),
      close: async (candidate) =>
        (await closeSeller(ports, candidate.terms.sellerNodeId, signal))
          .settlement,
      report: (code) => reportIdle(state.options.diagnostics, code),
    });
  };
}

export function refundableAtomic(entry: BatchPoolEntry): bigint {
  return (
    BigInt(entry.terms.depositAtomic) -
    BigInt(entry.stored?.snapshot.cumulativeAtomic ?? '0')
  );
}

interface IdleQuery {
  sellerNodeId: string;
  now: number;
  busy(sellerNodeId: string): boolean;
  retired?(channelId: string): boolean;
}
function idleOpen(entry: BatchPoolEntry, query: IdleQuery) {
  const stored = entry.stored;
  return (
    stored !== undefined &&
    entry.terms.sellerNodeId !== query.sellerNodeId &&
    !query.busy(entry.terms.sellerNodeId) &&
    !entry.legacy &&
    entry.ready &&
    entry.requestId === null &&
    !entry.uncertain &&
    !stored.pending &&
    !stored.recoverable &&
    !stored.settledPartial &&
    !stored.openingPending &&
    !stored.openingReturned &&
    !stored.notCreated &&
    !stored.released &&
    !stored.empty &&
    stored.snapshot.state === SESSION_STATES.OPEN &&
    stored.snapshot.channelId !== '' &&
    stored.snapshot.reservedAtomic === '0' &&
    query.retired?.(stored.snapshot.channelId) !== true &&
    query.now < entry.terms.expiresAt &&
    refundableAtomic(entry) > 0n
  );
}
export function idleOpenChannels(
  entries: readonly BatchPoolEntry[],
  query: IdleQuery,
): BatchPoolEntry[] {
  return entries
    .filter((entry) => idleOpen(entry, query))
    .sort(
      (earlier, later) =>
        (earlier.stored?.lastActivity ?? 0) -
          (later.stored?.lastActivity ?? 0) ||
        earlier.terms.sellerNodeId.localeCompare(later.terms.sellerNodeId),
    );
}

interface IdleRelease {
  sellerNodeId: string;
  candidates: readonly BatchPoolEntry[];
  available: bigint;
  target: bigint;
  signal: AbortSignal;
  observe?(entry: BatchPoolEntry): Promise<boolean>;
  check?(plan: readonly BatchPoolEntry[]): Promise<void>;
  close(entry: BatchPoolEntry): Promise<{ refundedAtomic: string } | undefined>;
  report?(code: IdleCode): void;
}
function reportIdle(sink: DiagnosticSink | undefined, code: IdleCode) {
  createDiagnostics({
    component: BUYER_IDLE_DEPOSIT_DIAGNOSTICS.component,
    operation: BUYER_IDLE_DEPOSIT_DIAGNOSTICS.operation,
    phases: Object.values(BUYER_IDLE_DEPOSIT_DIAGNOSTICS.phases),
    codes: Object.values(BUYER_IDLE_DEPOSIT_DIAGNOSTICS.codes),
    sink,
  })
    .start()
    .report({ phase: BUYER_IDLE_DEPOSIT_DIAGNOSTICS.phases.CLOSE, code });
}
export async function freeIdleDeposits(input: IdleRelease): Promise<bigint> {
  const { sellerNodeId, candidates, target, signal, report } = input;
  const observe = input.observe ?? (async () => false);
  let available = input.available;
  const freeable = candidates.reduce(
    (total, entry) => total + refundableAtomic(entry),
    0n,
  );
  if (available + freeable < target) return available;

  async function observed(entry: BatchPoolEntry) {
    try {
      return await observe(entry);
    } catch (error) {
      signal.throwIfAborted();
      report?.(BUYER_IDLE_DEPOSIT_DIAGNOSTICS.codes.CLOSE_FAILED);
      throw new UnsentBalanceFreeingError(sellerNodeId, { cause: error });
    }
  }

  const settled = new Set<BatchPoolEntry>();
  const plan: BatchPoolEntry[] = [];
  let reachable = available;
  for (const entry of candidates) {
    if (reachable >= target) break;
    if (await observed(entry)) {
      settled.add(entry);
      continue;
    }
    plan.push(entry);
    reachable += refundableAtomic(entry);
  }
  if (reachable < target) return available;
  await input.check?.(plan);

  for (const entry of candidates) {
    if (available >= target) break;
    if (settled.has(entry)) continue;
    signal.throwIfAborted();
    if (!plan.includes(entry) && (await observed(entry))) continue;
    let settlement: { refundedAtomic: string } | undefined;
    try {
      settlement = await input.close(entry);
    } catch (error) {
      signal.throwIfAborted();
      report?.(BUYER_IDLE_DEPOSIT_DIAGNOSTICS.codes.CLOSE_FAILED);
      throw new UnsentBalanceFreeingError(sellerNodeId, { cause: error });
    }
    if (settlement === undefined) {
      report?.(BUYER_IDLE_DEPOSIT_DIAGNOSTICS.codes.CLOSE_UNSETTLED);
      throw new UnsentBalanceFreeingError(sellerNodeId);
    }
    available += BigInt(settlement.refundedAtomic);
  }
  return available;
}
