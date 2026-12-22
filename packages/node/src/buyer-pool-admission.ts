// In-process ownership for bounded seller concurrency; durable journals remain the financial authority.
import { TRANSPORT_LIMITS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  batchSessionTerminal,
  type BatchBuyerPool,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import {
  PaymentSessionError,
  SESSION_CODES,
  sessionFail,
  UnsentChannelCountError,
  UnsentChannelLimitError,
  type PaymentSessionTerms,
  type SessionCode,
} from '@gyblos/protocol/payment-session';

import { buyerQuestionDigest } from './batch-block-buyer';
import { UnsentSellerChoiceError } from './buyer-channel-prepare';
import { UnsentSellerBusyError } from './buyer-paid-error';
import { admitRetiredLegacy } from './buyer-pool-return';
import { checkWalletBalance, walletRefusal } from './buyer-wallet-check';
import { preparedOutcome, type SellerPreparation } from './opening-preparation';
import { bounded } from './operation';
import type { BuyerSessionBackend } from './session-backend';
import { poolDepositLimit, type BuyerSessionPolicy } from './session-policy';

export interface PoolLease {
  requestId: string;
  registered: boolean;
  running: boolean;
  sent: boolean;
}
function createLease(requestId: string): PoolLease {
  return {
    requestId,
    registered: false,
    running: true,
    sent: false,
  };
}
function trackOperation<T>(
  pending: Set<Promise<unknown>>,
  operation: Promise<T>,
) {
  pending.add(operation);
  void operation.then(
    () => pending.delete(operation),
    () => pending.delete(operation),
  );
  return operation;
}
function forbid(): never {
  return sessionFail(SESSION_CODES.BUSY);
}
function ownsRequest(lease: PoolLease | undefined, id: string | null) {
  return !!lease?.registered && lease.running && lease.requestId === id;
}
function createExpiries() {
  const expiring = new Map<
    string,
    { resolutions: Set<Promise<unknown>>; ended: Promise<void> }
  >();
  const pending = new Set<Promise<unknown>>();
  return {
    has: (id: string) => expiring.has(id),
    ended: async (id: string) => expiring.get(id)?.ended,
    resolving(id: string, operation: Promise<boolean>) {
      const current = expiring.get(id);
      return current
        ? trackOperation(current.resolutions, operation)
        : operation;
    },
    async run(id: string, run: () => Promise<void>) {
      if (expiring.has(id)) return;
      const resolutions = new Set<Promise<unknown>>();
      const task = trackOperation(
        pending,
        Promise.resolve()
          .then(run)
          .finally(async () => {
            while (resolutions.size) await Promise.allSettled(resolutions);
            expiring.delete(id);
          }),
      );
      const ended = task.catch(() => undefined);
      expiring.set(id, { resolutions, ended });
      await task;
    },
    async settled() {
      while (pending.size) await Promise.allSettled([...pending]);
    },
  };
}
function createRecoveries() {
  const settling = new Map<string, Promise<boolean>>();
  const recovering = new Map<string, Promise<boolean>>();
  const shared = (
    running: Map<string, Promise<boolean>>,
    id: string,
    work: () => Promise<boolean>,
  ) => {
    const current = running.get(id);
    if (current) return current;
    const task = Promise.resolve()
      .then(work)
      .finally(() => running.delete(id));
    running.set(id, task);
    return task;
  };
  return {
    recovering: (id: string) => recovering.has(id),
    recovered: (id: string) => recovering.get(id)?.catch(() => undefined),
    settling: (id: string, work: () => Promise<boolean>) =>
      shared(settling, id, work),
    recovery: (id: string, work: () => Promise<boolean>) =>
      shared(recovering, id, work),
  };
}
type PoolTouch = <R>(
  sellerNodeId: string,
  work: () => Promise<R>,
) => Promise<R>;

function createSummaryGate(
  leases: Map<string, PoolLease>,
  expiries: ReturnType<typeof createExpiries>,
  track: <T>(operation: Promise<T>) => Promise<T>,
  closing: () => boolean,
  preparing: ReadonlyMap<string, SellerPreparation>,
  recoveries: ReturnType<typeof createRecoveries>,
) {
  const touched = new Set<string>();
  let summarizing = false;
  const touch: PoolTouch = async (sellerNodeId, work) => {
    if (recoveries.recovering(sellerNodeId))
      await recoveries.recovered(sellerNodeId);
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
    releaseEnded: expiries.ended,
    summarizing: () => summarizing,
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
function createBlock() {
  const blocked = new Map<string, { code: SessionCode; revision: number }>();
  let revision = 0;
  const isBlocked = (id?: string) =>
    id === undefined ? blocked.size > 0 : blocked.has(id);
  const reason = (id?: string) =>
    (id === undefined ? blocked.values().next().value : blocked.get(id))
      ?.code ?? SESSION_CODES.UNVERIFIED;
  return {
    revision: () => revision,
    reason,
    isBlocked,
    uncertain(id: string, code: SessionCode = SESSION_CODES.UNVERIFIED) {
      blocked.set(id, { code, revision: ++revision });
    },
    clear(observed: number, id?: string) {
      for (const [seller, entry] of blocked)
        if ((id ?? seller) === seller && entry.revision <= observed)
          blocked.delete(seller);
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
export function createPoolAdmissions() {
  const leases = new Map<string, PoolLease>();
  const preparing = new Map<string, SellerPreparation>();
  const pending = new Set<Promise<unknown>>();
  const expiries = createExpiries();
  const blockState = createBlock();
  const recoveries = createRecoveries();
  let queue = Promise.resolve();
  let closing = false;
  const track = <T>(task: Promise<T>) => trackOperation(pending, task);
  const gate = createSummaryGate(
    leases,
    expiries,
    track,
    () => closing,
    preparing,
    recoveries,
  );
  return {
    leases,
    reserved: new Map<string, bigint>(),
    ...gate,
    settling: recoveries.settling,
    recovery: recoveries.recovery,
    ownsRequest: (id: string | null, seller: string) =>
      ownsRequest(leases.get(seller), id) ||
      (id !== null && preparing.get(seller)?.requestId === id),
    prepare: <T>(id: string, requestId: string, run: () => Promise<T>) =>
      prepareSeller(gate.touch, expiries, preparing, [id, requestId], run),
    enter(id: string, requestId: string) {
      if (closing) return forbid();
      if (gate.touching(id)) throw new UnsentSellerBusyError(id, true);
      if (leases.has(id) || leases.size >= TRANSPORT_LIMITS.maxConcurrent)
        return forbid();
      const lease = createLease(requestId);
      leases.set(id, lease);
      return lease;
    },
    leave(id: string, lease: PoolLease) {
      if (leases.get(id) === lease) leases.delete(id);
    },
    resolving: expiries.resolving,
    expire: (id: string, run: () => Promise<void>) =>
      closing ||
      gate.summarizing() ||
      leases.has(id) ||
      gate.touching(id) ||
      recoveries.recovering(id) ||
      preparing.has(id)
        ? Promise.resolve()
        : expiries.run(id, run),
    beforeExecute(id: string) {
      const lease = leases.get(id);
      if (
        !lease ||
        !lease.registered ||
        !lease.running ||
        blockState.isBlocked(id) ||
        closing
      )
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
) {
  const digest = buyerQuestionDigest(input.messages, keyId);
  for (const entry of await bounded(entries, signal))
    if (entry.stored?.interruptedQuestions?.includes(digest))
      throw new UnsentSellerChoiceError(
        SESSION_CODES.STATUS_UNKNOWN,
        entry.terms.sellerNodeId,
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
  state: { managers: Map<string, { close(): Promise<void> }> },
) {
  const nodeId = quote.offer.nodeId;
  const row = (await pool.list()).find(
    (entry) => entry.terms.sellerNodeId === nodeId,
  );
  if (row) return row;
  await admitRetiredLegacy(quote, pool);
  const cached = state.managers.get(nodeId);
  state.managers.delete(nodeId);
  await cached?.close();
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
) {
  return walletRefusal(() => pool.allocate(terms));
}
export async function poolChannelBackend(
  pool: BatchBuyerPool,
  id: string,
): Promise<BuyerSessionBackend> {
  const backend = await pool.backend(id);
  return {
    inspect: backend.inspect.bind(backend),
    create: backend.create.bind(backend),
    observe: backend.observe.bind(backend),
    availableBalance: backend.availableBalance?.bind(backend),
    admitRenewal: (terms, retire) => pool.admitRenewal(id, terms, retire),
    renew: (channelId, terms, switchSeller, retire) =>
      switchSeller
        ? sessionFail(SESSION_CODES.BINDING)
        : walletRefusal(() =>
            pool.renew(id, channelId, terms, retire === true),
          ),
  };
}
