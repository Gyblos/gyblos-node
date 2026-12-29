import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { idleReleaseAllowed } from '@gyblos/core/channel-reconcile';
import {
  entryCommitted,
  entryHeld,
  type BatchBuyerPool,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import { batchError } from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import {
  verifyUnsentPoolQuote,
  type StartChannelWork,
} from './buyer-channel-prepare';
import { UnopenedQuoteError } from './buyer-opening-retry';
import { remoteBusy, UnsentBalanceFreeingError } from './buyer-paid-error';
import { checkChannelCount } from './buyer-pool-admission';
import { closeSeller, type summarizePool } from './buyer-pool-summary';
import {
  checkFreedByOther,
  refundShown,
  type PoolQuestion,
  type ReleaseTurn,
} from './channel-reconcile-job-freed';
import { BUYER_IDLE_DEPOSIT_DIAGNOSTICS } from './constants';
import {
  mayFreeIdleDeposits,
  newSessionTerms,
  poolDepositLimit,
  type BuyerSessionPolicy,
  type DepositShortfall,
} from './session-policy';
import type { PoolState } from './session-pool-state';

type SummaryPorts = Parameters<typeof summarizePool>[0];
type IdleCode =
  (typeof BUYER_IDLE_DEPOSIT_DIAGNOSTICS.codes)[keyof typeof BUYER_IDLE_DEPOSIT_DIAGNOSTICS.codes];

interface IdleObserveOps {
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
    (total, entry) => total + BigInt(entryCommitted(entry)),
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

function idleCloser<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  ports: SummaryPorts,
  requestId: string,
  question: PoolQuestion,
  signal: AbortSignal,
) {
  const { releases } = state.admission;
  const { closes } = releases;
  const permitted: ReturnType<typeof closes.take> = [];
  let refused: unknown;
  return {
    refusal: () => refused,
    permit(count: number) {
      if (question.fixed || count === 0) return true;
      const taken = closes.take(count, state.options.now());
      permitted.push(...taken);
      return taken.length === count;
    },
    unused: () => closes.giveBack(permitted),
    async close({ terms, stored }: BatchPoolEntry) {
      refused = undefined;
      const channelId = stored?.snapshot.channelId ?? '';
      const askedAt = state.options.askedAt?.(requestId);
      if (askedAt !== undefined && releases.unsettledSince(channelId, askedAt))
        return undefined;
      const used = permitted.splice(0, 1);
      const { settlement } = await closeSeller(
        ports,
        terms.sellerNodeId,
        signal,
        (error) => {
          refused = error;
        },
      );
      if (settlement === undefined && remoteBusy(refused))
        closes.giveBack(used);
      releases.closed(channelId, settlement !== undefined);
      return settlement;
    },
  };
}

export type { PoolQuestion };
export function idleRelease<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  pool: BatchBuyerPool,
  quote: SignedOfferV2,
  signal: AbortSignal,
  manager: (
    state: PoolState<Remote>,
    entry: BatchPoolEntry,
  ) => ReturnType<SummaryPorts['host']>,
  shortfall: DepositShortfall,
  { authorize, released }: ReleaseTurn,
) {
  const { requestId } = quote.offer;
  const { freed } = state.admission.releases;
  const question = state.options.question?.(requestId) ?? {
    ended: new AbortController().signal,
    fixed: false,
  };
  const spares = state.options.sparesIdle?.(requestId) === true;
  if (released || !mayFreeIdleDeposits(state.options.policy) || spares)
    return checkFreedByOther(state, quote, shortfall);
  if (freed.freedEnough(question, shortfall.target))
    return freed.keeps(question)
      ? refundShown(state, question, shortfall, signal)
      : checkFreedByOther(state, quote, shortfall);
  const ports: SummaryPorts = {
    ...state.options,
    pool: async () => pool,
    host: (entry) => manager(state, entry),
    touch: state.admission.touch,
    lifetime: state.lifetime.signal,
    operationMs: state.operationMs,
  };
  return releaser(state, pool, quote, signal, ports, shortfall, [
    question,
    authorize,
  ]);
}

function observer(ports: SummaryPorts, signal: AbortSignal) {
  const { closeMs } = BATCH_SESSION_DEFAULTS;
  const ops: IdleObserveOps = {
    touch: ports.touch,
    observe: (candidate) =>
      ports
        .host(candidate)
        .reconcile(AbortSignal.any([signal, AbortSignal.timeout(closeMs)])),
    resolve: async (candidate) =>
      (await ports.pool()).resolve(
        candidate.terms.sellerNodeId,
        undefined,
        candidate.stored?.snapshot.channelId,
        null,
      ),
  };
  return (entry: BatchPoolEntry) => observeIdle(ops, entry);
}

function releaser<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  pool: BatchBuyerPool,
  quote: SignedOfferV2,
  signal: AbortSignal,
  ports: SummaryPorts,
  { target, refresh, ...shortfall }: DepositShortfall,
  [question, authorize]: [PoolQuestion, StartChannelWork],
) {
  return async () => {
    let { available } = shortfall;
    const now = state.options.now();
    await verifyUnsentPoolQuote(
      quote,
      newSessionTerms(quote, state.options.policy, now),
      state.options.endpoint.id().toString(),
      now,
    );
    const sellerNodeId = quote.offer.nodeId;
    if (await state.reconciliation?.forIdleRelease(signal, sellerNodeId)) {
      const updated = await refresh();
      if (updated === null) return;
      available = updated;
    }
    signal.throwIfAborted();
    const closer = idleCloser(
      state,
      ports,
      quote.offer.requestId,
      question,
      signal,
    );
    const candidates = idleOpenChannels(await pool.list(), {
      sellerNodeId,
      now: state.options.now(),
      busy: (id) =>
        state.admission.leases.has(id) || state.admission.touching(id),
      retired: (channelId) => state.options.retired?.(channelId) === true,
    });
    const freed = await freeIdleDeposits({
      sellerNodeId,
      candidates,
      available,
      target,
      signal,
      observe: observer(ports, signal),
      check: async (plan) => {
        await checkFreeingLimits(
          state.options.policy,
          pool,
          plan,
          sellerNodeId,
        );
        if (!closer.permit(plan.length)) return false;
        await authorize(async () => {});
        return true;
      },
      permitMore: () => closer.permit(1),
      close: closer.close,
      report: (code, error = closer.refusal()) =>
        reportIdle(state.options.diagnostics, code, error),
    }).finally(closer.unused);
    if (freed > available && freed >= target) {
      state.admission.releases.freed.keep(
        question,
        sellerNodeId,
        freed,
        BigInt(state.options.policy.depositAtomic),
      );
      throw new UnopenedQuoteError(sellerNodeId);
    }
  };
}

export function refundableAtomic(entry: BatchPoolEntry): bigint {
  return (
    BigInt(entryHeld(entry)) -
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
    idleReleaseAllowed(entry, query.now) &&
    query.retired?.(stored.snapshot.channelId) !== true &&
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
  check?(plan: readonly BatchPoolEntry[]): Promise<boolean | void>;
  permitMore?(): boolean;
  close(
    entry: BatchPoolEntry,
  ): Promise<{ refundedAtomic: string | null } | undefined>;
  report?(code: IdleCode, error?: unknown): void;
}
function reportIdle(
  sink: DiagnosticSink | undefined,
  code: IdleCode,
  error: unknown,
) {
  const { CLOSE, REFUSAL } = BUYER_IDLE_DEPOSIT_DIAGNOSTICS.phases;
  const diagnostic = createDiagnostics({
    component: BUYER_IDLE_DEPOSIT_DIAGNOSTICS.component,
    operation: BUYER_IDLE_DEPOSIT_DIAGNOSTICS.operation,
    phases: Object.values(BUYER_IDLE_DEPOSIT_DIAGNOSTICS.phases),
    codes: [
      ...Object.values(BUYER_IDLE_DEPOSIT_DIAGNOSTICS.codes),
      ...Object.values(SESSION_CODES),
      ...Object.values(PAID_EXECUTION_CODES),
    ],
    sink,
  }).start();
  diagnostic.report({ phase: CLOSE, code });
  if (error !== undefined)
    diagnostic.report({ phase: REFUSAL, code: batchError(error).code });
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
      report?.(BUYER_IDLE_DEPOSIT_DIAGNOSTICS.codes.CLOSE_FAILED, error);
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
  if ((await input.check?.(plan)) === false) return available;

  for (const entry of candidates) {
    if (available >= target) break;
    if (settled.has(entry)) continue;
    signal.throwIfAborted();
    if (!plan.includes(entry)) {
      if (await observed(entry)) continue;
      if (input.permitMore?.() === false) break;
    }
    let settlement: { refundedAtomic: string | null } | undefined;
    try {
      settlement = await input.close(entry);
    } catch (error) {
      signal.throwIfAborted();
      report?.(BUYER_IDLE_DEPOSIT_DIAGNOSTICS.codes.CLOSE_FAILED, error);
      throw new UnsentBalanceFreeingError(sellerNodeId, { cause: error });
    }
    if (settlement === undefined) {
      report?.(BUYER_IDLE_DEPOSIT_DIAGNOSTICS.codes.CLOSE_UNSETTLED);
      throw new UnsentBalanceFreeingError(sellerNodeId);
    }
    available += BigInt(settlement.refundedAtomic ?? '0');
  }
  return available;
}
