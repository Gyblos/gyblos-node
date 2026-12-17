import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type {
  BatchBuyerPool,
  BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  SESSION_STATES,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import { verifyUnsentPoolQuote } from './buyer-channel-prepare';
import { UnsentBalanceFreeingError } from './buyer-paid-error';
import { checkChannelCount } from './buyer-pool-admission';
import { closeSeller, type summarizePool } from './buyer-pool-summary';
import type { PoolState } from './buyer-session-pool';
import { BUYER_IDLE_DEPOSIT_DIAGNOSTICS } from './constants';
import {
  mayFreeIdleDeposits,
  newSessionTerms,
  openingTerms,
  poolDepositLimit,
  type BuyerSessionPolicy,
} from './session-policy';

type SummaryPorts = Parameters<typeof summarizePool>[0];
type Refund = { refundedAtomic: string } | undefined;
type IdleCode =
  (typeof BUYER_IDLE_DEPOSIT_DIAGNOSTICS.codes)[keyof typeof BUYER_IDLE_DEPOSIT_DIAGNOSTICS.codes];

export interface IdleCloseOps {
  touch: SummaryPorts['touch'];
  observe(entry: BatchPoolEntry): Promise<Refund>;
  resolve(sellerNodeId: string): Promise<unknown>;
  close(entry: BatchPoolEntry): Promise<Refund>;
}

export async function closeIdleCandidate(
  ops: IdleCloseOps,
  entry: BatchPoolEntry,
): Promise<Refund> {
  const settled = await ops.touch(entry.terms.sellerNodeId, () =>
    ops.observe(entry),
  );
  if (settled !== undefined) {
    await ops.resolve(entry.terms.sellerNodeId);
    return { refundedAtomic: '0' };
  }
  return ops.close(entry);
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
    mayFreeIdleDeposits(state.options.policy)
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
    const plan = freeingPlan(candidates, available, target);
    if (plan === undefined) return available;
    await checkFreeingLimits(state.options.policy, pool, plan, sellerNodeId);
    return freeIdleDeposits({
      sellerNodeId,
      candidates,
      available,
      target,
      signal,
      report: (code) => reportIdle(state.options.diagnostics, code),

      close: (entry) =>
        closeIdleCandidate(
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
            resolve: async (id) => (await ports.pool()).resolve(id),
            close: async (candidate) =>
              (await closeSeller(ports, candidate.terms.sellerNodeId, signal))
                .settlement,
          },
          entry,
        ),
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
  const { sellerNodeId, candidates, target, signal, close, report } = input;
  let available = input.available;
  const freeable = candidates.reduce(
    (total, entry) => total + refundableAtomic(entry),
    0n,
  );
  if (available + freeable < target) return available;
  for (const entry of candidates) {
    if (available >= target) break;
    let settlement: { refundedAtomic: string } | undefined;
    try {
      settlement = await close(entry);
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

export function freeingPlan(
  candidates: readonly BatchPoolEntry[],
  available: bigint,
  target: bigint,
) {
  let total = available;
  const plan: BatchPoolEntry[] = [];
  for (const entry of candidates) {
    if (total >= target) break;
    plan.push(entry);
    total += refundableAtomic(entry);
  }
  return total >= target ? plan : undefined;
}
