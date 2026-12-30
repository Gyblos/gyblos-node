// In-process ownership for bounded seller concurrency; durable journals remain the financial authority.
import { BUYER_LIMITS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  batchSessionTerminal,
  type BatchBuyerPool,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import {
  SESSION_CODES,
  sessionFail,
  UnsentChannelCountError,
  UnsentChannelLimitError,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { buyerQuestionDigest } from './batch-block-buyer';
import { UnsentSellerChoiceError } from './buyer-channel-prepare';
import { UnsentSellerBusyError } from './buyer-paid-error';
import { admitRetiredLegacy, closeCached } from './buyer-pool-return';
import { checkWalletBalance, walletRefusal } from './buyer-wallet-check';
import { createExpiries, createReleases } from './channel-reconcile-job-checks';
import { preparedOutcome, type SellerPreparation } from './opening-preparation';
import { bounded, trackOperation } from './operation';
import type { BuyerSessionBackend } from './session-backend';
import { poolDepositLimit, type BuyerSessionPolicy } from './session-policy';
import { createBlock, createRecoveries } from './session-pool-block';
import { occupiedSlots, openingQueue } from './session-pool-opening-queue';

export interface PoolLease {
  requestId: string;
  registered: boolean;
  running: boolean;
  sent: boolean;
  children: Map<string, PoolLease>;
  joined?: boolean;
  finished?: boolean;
}
function createLease(requestId: string): PoolLease {
  return {
    requestId,
    children: new Map(),
    registered: false,
    running: true,
    sent: false,
  };
}
function forbid(): never {
  return sessionFail(SESSION_CODES.BUSY);
}
function ownsRequest(lease: PoolLease | undefined, id: string | null) {
  return !!lease?.registered && lease.running && lease.requestId === id;
}
export type PoolTouch = <R>(
  sellerNodeId: string,
  work: () => Promise<R>,
  signal?: AbortSignal,
) => Promise<R>;

function createSummaryGate(
  leases: Map<string, PoolLease>,
  expiries: ReturnType<typeof createExpiries>,
  track: <T>(operation: Promise<T>) => Promise<T>,
  closing: () => boolean,
  preparing: ReadonlyMap<string, SellerPreparation>,
) {
  const recoveries = createRecoveries();
  const touched = new Set<string>();
  let summarizing = false;
  const reserved = new Map<string, bigint>();
  const releases = createReleases(reserved);
  const touch: PoolTouch = async (sellerNodeId, work, signal) => {
    const recovered = recoveries.recovered(sellerNodeId);
    if (recovered) await (signal ? bounded(recovered, signal) : recovered);
    if (
      touched.has(sellerNodeId) ||
      leases.has(sellerNodeId) ||
      expiries.has(sellerNodeId)
    )
      return forbid();
    touched.add(sellerNodeId);
    try {
      return await work();
    } finally {
      touched.delete(sellerNodeId);
    }
  };
  const idle = () =>
    !closing() && !summarizing && !leases.size && !preparing.size;
  return {
    idle,
    preparing,
    touch,
    touching: (id: string) => touched.has(id) || expiries.has(id),
    settling: recoveries.settling,
    recovering: recoveries.recovering,
    recovery: recoveries.recovery,
    releaseEnded: expiries.ended,
    checksOverlap: expiries.overlap,
    checksEnded: expiries.settled,
    releases,
    reserved,
    spent(sellerNodeId: string) {
      reserved.delete(sellerNodeId);
      releases.freed.spent(sellerNodeId);
    },
    summarizing: () => summarizing,
    maintainSeller: async <T>(run: () => Promise<T>): Promise<T> =>
      closing() ? forbid() : track(run()),
    async maintain<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
      if (!idle()) return forbid();
      summarizing = true;
      try {
        await bounded(expiries.settled(), signal);
        return await track(Promise.resolve().then(run));
      } finally {
        summarizing = false;
      }
    },
  };
}
function prepareSeller<T>(
  touch: PoolTouch,
  expiries: ReturnType<typeof createExpiries>,
  preparing: Map<string, SellerPreparation>,
  [id, requestId]: [string, string],
  run: () => Promise<T>,
) {
  if (expiries.has(id)) throw new UnsentSellerBusyError(id, true);
  return preparedOutcome(preparing, [id, requestId], (started) =>
    touch(id, () => {
      started();
      return run();
    }),
  );
}
function poolOwners(
  leases: Map<string, PoolLease>,
  closing: () => boolean,
  gate: ReturnType<typeof createSummaryGate>,
  blockState: ReturnType<typeof createBlock>,
) {
  return {
    enter(id: string, requestId: string, width: number) {
      if (closing()) return forbid();
      if (gate.touching(id)) throw new UnsentSellerBusyError(id, true);
      const active = leases.get(id);
      if (!active && leases.size >= BUYER_LIMITS.maxConcurrent) return forbid();
      const lease = createLease(requestId);
      if (active) {
        if (blockState.isBlocked(id)) return sessionFail(blockState.reason(id));
        if (
          occupiedSlots(active) >= width ||
          active.children.has(requestId) ||
          !active.sent ||
          !active.running ||
          active.requestId === requestId
        )
          return forbid();
        lease.joined = true;
        active.children.set(requestId, lease);
        return lease;
      }
      leases.set(id, lease);
      return lease;
    },
    leave(id: string, lease: PoolLease) {
      const root = leases.get(id);
      if (!root) return;
      lease.finished = true;
      root.children.delete(lease.requestId);
      if (root.finished && !root.children.size) {
        gate.reserved.delete(id);
        leases.delete(id);
      }
    },
  };
}
export function createPoolAdmissions() {
  const leases = new Map<string, PoolLease>();
  const preparing = new Map<string, SellerPreparation>();
  const pending = new Set<Promise<unknown>>();
  const expiries = createExpiries();
  const blockState = createBlock();
  let queue = Promise.resolve();
  let closing = false;
  const track = <T>(task: Promise<T>) => trackOperation(pending, task);
  const gate = createSummaryGate(
    leases,
    expiries,
    track,
    () => closing,
    preparing,
  );
  const owners = poolOwners(leases, () => closing, gate, blockState);
  const opening = openingQueue(leases, owners.enter);
  return {
    leases,
    ...gate,
    opensSeller: (seller: string) =>
      preparing.has(seller) || leases.get(seller)?.running === true,
    ownsRequest: (id: string | null, seller: string) =>
      ownsRequest(leases.get(seller), id) ||
      (id !== null && ownsRequest(leases.get(seller)?.children.get(id), id)) ||
      (id !== null && preparing.get(seller)?.requestId === id),
    prepare: <T>(id: string, requestId: string, run: () => Promise<T>) =>
      prepareSeller(gate.touch, expiries, preparing, [id, requestId], run),
    acquire: opening.acquire,
    advance: opening.advance,
    leave(id: string, lease: PoolLease) {
      owners.leave(id, lease);
      opening.advance(id);
    },
    resolving: expiries.resolving,
    expire: (id: string, run: () => Promise<void>) =>
      closing ||
      gate.summarizing() ||
      leases.has(id) ||
      gate.touching(id) ||
      gate.recovering(id) ||
      preparing.has(id)
        ? Promise.resolve()
        : expiries.run(id, run),
    beforeExecute(id: string, requestId: string) {
      const root = leases.get(id);
      const lease =
        root?.requestId === requestId ? root : root?.children.get(requestId);
      if (!lease || lease.finished) return forbid();
      if (!ownsRequest(lease, requestId) || blockState.isBlocked(id) || closing)
        return sessionFail(blockState.reason(id));
      lease.sent = true;
    },
    ...blockState,
    check(id?: string) {
      if (blockState.isBlocked(id) || closing)
        return sessionFail(blockState.reason(id));
    },
    serial<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      const task = queue.then(run);
      queue = task.then(
        () => {},
        () => {},
      );
      return signal ? bounded(task, signal) : task;
    },
    track,
    async drain() {
      closing = true;
      while (pending.size) await Promise.allSettled([...pending]);
      await queue;
    },
  };
}

export async function checkPoolInterrupted(
  entries: Promise<BatchPoolEntry[]>,
  input: FreeExecutionBuildInput,
  keyId: string | undefined,
  signal: AbortSignal,
  ownsRequest: (id: string | null, sellerNodeId: string) => boolean,
) {
  const digest = buyerQuestionDigest(input.messages, keyId);
  for (const { requestId, stored, terms } of await bounded(entries, signal))
    if (
      stored?.interruptedQuestions?.includes(digest) ||
      (stored?.partialQuestion === digest &&
        !ownsRequest(requestId, terms.sellerNodeId))
    )
      throw new UnsentSellerChoiceError(
        SESSION_CODES.STATUS_UNKNOWN,
        terms.sellerNodeId,
      );
}
export async function checkChannelCount(
  policy: Pick<BuyerSessionPolicy, 'maxChannels'>,
  pool: Pick<BatchBuyerPool, 'list'>,
  nodeId: string,
) {
  const live = (await pool.list()).filter(
    (entry) =>
      !batchSessionTerminal(entry.stored) &&
      !(entry.stored?.empty && entry.requestId === null && !entry.uncertain) &&
      !entry.stored?.openingReturned,
  );
  if (live.some((entry) => entry.terms.sellerNodeId === nodeId)) return;
  if (live.length >= (policy.maxChannels ?? BATCH_SESSION_DEFAULTS.maxChannels))
    throw new UnsentChannelCountError(nodeId);
}
export async function sellerRow(
  pool: Pick<BatchBuyerPool, 'list' | 'retiredLegacy'>,
  quote: SignedOfferV2,
  state: {
    managers: Map<string, { close(): Promise<void> }>;
    options: Parameters<typeof admitRetiredLegacy>[0];
  },
) {
  const nodeId = quote.offer.nodeId;
  const row = (await pool.list()).find(
    (entry) => entry.terms.sellerNodeId === nodeId,
  );
  if (row) return row;
  await admitRetiredLegacy(state.options, quote, state.managers, pool);
  await closeCached(state.managers, nodeId);
}
export async function countedPool(
  options: { policy: Pick<BuyerSessionPolicy, 'maxChannels'> },
  pool: Promise<BatchBuyerPool>,
  terms: Pick<PaymentSessionTerms, 'sellerNodeId'>,
  fresh: boolean,
) {
  const ready = await pool;
  const row = fresh
    ? undefined
    : (await ready.list()).find(
        (entry) => entry.terms.sellerNodeId === terms.sellerNodeId,
      );
  if (fresh || row?.stored?.empty)
    await checkChannelCount(options.policy, ready, terms.sellerNodeId);
  return ready;
}
export async function checkPoolBudget(
  policy: BuyerSessionPolicy,
  pool: BatchBuyerPool,
  existing: BatchPoolEntry | undefined,
  terms: BatchPoolEntry['terms'],
  signal: AbortSignal,
) {
  if (!existing || existing.stored?.empty)
    await checkChannelCount(policy, pool, terms.sellerNodeId);
  const limit = poolDepositLimit(policy);
  const { committedAtomic, availableAtomic } = await pool.budget();
  if (
    !existing &&
    ((availableAtomic !== null &&
      BigInt(availableAtomic) < BigInt(terms.depositAtomic)) ||
      (limit !== undefined &&
        BigInt(committedAtomic) + BigInt(terms.depositAtomic) > BigInt(limit)))
  )
    throw new UnsentChannelLimitError(terms.sellerNodeId);
  if (
    !existing ||
    !!existing.stored?.notCreated ||
    !!existing.stored?.openingReturned
  )
    await checkWalletBalance(pool, terms, signal);
}
export function allocateFunded(
  pool: BatchBuyerPool,
  terms: PaymentSessionTerms,
  window?: number,
) {
  return walletRefusal(() => pool.allocate(terms, window));
}
export async function poolChannelBackend(
  pool: BatchBuyerPool,
  id: string,
  heldFrom: (sellerNodeId: string) => bigint,
): Promise<BuyerSessionBackend> {
  const backend = await pool.backend(id);
  return {
    inspect: backend.inspect.bind(backend),
    create: backend.create.bind(backend),
    observe: backend.observe.bind(backend),
    availableBalance: backend.availableBalance?.bind(backend),
    admitRenewal: (terms, retire) => pool.admitRenewal(id, terms, retire),
    topUp:
      pool.topUp &&
      ((terms, request, sign, signal) =>
        pool.topUp!(
          terms,
          { ...request, reservedAtomic: heldFrom(id) },
          sign,
          signal,
        )),
    renew: (channelId, terms, switchSeller, retire, _pooled, maxInFlight) =>
      switchSeller
        ? sessionFail(SESSION_CODES.BINDING)
        : walletRefusal(() =>
            pool.renew(id, channelId, terms, retire === true, maxInFlight),
          ),
  };
}
