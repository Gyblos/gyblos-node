// In-process ownership for bounded seller concurrency; durable journals remain the financial authority.
import { TRANSPORT_LIMITS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  batchSessionTerminal,
  type BatchBuyerPool,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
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
import { checkWalletBalance, walletRefusal } from './buyer-wallet-check';
import { bounded } from './operation';
import type { BuyerSessionBackend } from './session-backend';
import { poolDepositLimit, type BuyerSessionPolicy } from './session-policy';

export interface PoolLease {
  requestId: string;
  registered: boolean;
  running: boolean;
  sent: boolean;
  controller: AbortController;
}
function createLease(requestId: string): PoolLease {
  return {
    requestId,
    registered: false,
    running: true,
    sent: false,
    controller: new AbortController(),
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
function abortUnsent(leases: Map<string, PoolLease>, code: SessionCode) {
  for (const lease of leases.values())
    if (!lease.sent) lease.controller.abort(new PaymentSessionError(code));
}
function createExpiries() {
  const expiring = new Set<string>();
  const pending = new Set<Promise<unknown>>();
  return {
    has: (id: string) => expiring.has(id),
    async run(id: string, run: () => Promise<void>) {
      if (expiring.has(id)) return;
      expiring.add(id);
      try {
        await trackOperation(pending, Promise.resolve().then(run));
      } finally {
        expiring.delete(id);
      }
    },
    async settled() {
      while (pending.size) await Promise.allSettled([...pending]);
    },
  };
}
function createBlock(leases: Map<string, PoolLease>) {
  let blocked: SessionCode | null = null;
  let revision = 0;
  let unreachable = false;
  const uncertain = (code: SessionCode = SESSION_CODES.UNVERIFIED) => {
    revision++;
    blocked = code;
    abortUnsent(leases, code);
  };
  return {
    uncertain,
    revision: () => revision,
    reason: () => blocked ?? SESSION_CODES.UNVERIFIED,
    isBlocked: () => blocked !== null,
    async recover(run: () => Promise<void>) {
      try {
        await run();
      } catch (error) {
        if (
          error instanceof BatchChannelError &&
          error.code === SESSION_CODES.STATUS_UNKNOWN
        )
          unreachable = true;
      }
    },
    block(value: boolean, observed = revision) {
      if (value)
        uncertain(
          unreachable ? SESSION_CODES.STATUS_UNKNOWN : SESSION_CODES.UNVERIFIED,
        );
      else if (observed === revision) blocked = null;
      unreachable = false;
      return blocked !== null;
    },
  };
}
export function createPoolAdmissions() {
  const leases = new Map<string, PoolLease>();
  const pending = new Set<Promise<unknown>>();
  const expiries = createExpiries();
  const blockState = createBlock(leases);
  let queue = Promise.resolve();
  let maintenance = false;
  let closing = false;
  const track = <T>(operation: Promise<T>) =>
    trackOperation(pending, operation);
  return {
    leases,
    ownsRequest: (id: string | null, seller: string) =>
      ownsRequest(leases.get(seller), id),
    enter(id: string, requestId: string) {
      if (closing) return forbid();
      if (maintenance || expiries.has(id))
        throw new UnsentSellerBusyError(id, true);
      if (leases.has(id) || leases.size >= TRANSPORT_LIMITS.maxConcurrent)
        return forbid();
      const lease = createLease(requestId);
      leases.set(id, lease);
      return lease;
    },
    leave(id: string, lease: PoolLease) {
      if (leases.get(id) === lease) leases.delete(id);
    },
    expire: (id: string, run: () => Promise<void>) =>
      closing || maintenance || leases.has(id)
        ? Promise.resolve()
        : expiries.run(id, run),
    beforeExecute(id: string) {
      const lease = leases.get(id);
      if (
        !lease ||
        !lease.registered ||
        !lease.running ||
        blockState.isBlocked() ||
        closing
      )
        return sessionFail(blockState.reason());
      lease.controller.signal.throwIfAborted();
      lease.sent = true;
    },
    ...blockState,
    check() {
      if (blockState.isBlocked() || closing)
        return sessionFail(blockState.reason());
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
    async maintain<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
      if (closing || maintenance || leases.size) return forbid();
      maintenance = true;
      try {
        await bounded(expiries.settled(), signal);
        return await track(Promise.resolve().then(run));
      } finally {
        maintenance = false;
      }
    },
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
  pool: Pick<BatchBuyerPool, 'list'>,
  nodeId: string,
  managers: Map<string, { close(): Promise<void> }>,
) {
  const row = (await pool.list()).find(
    (entry) => entry.terms.sellerNodeId === nodeId,
  );
  if (row) return row;
  const cached = managers.get(nodeId);
  managers.delete(nodeId);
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
