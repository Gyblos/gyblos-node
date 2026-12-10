// Shared deposit authority counts spent plus still-committed funds; only proved refunds return credit.
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { canonicalJson } from '@gyblos/protocol';
import { controlAtomic, controlHex } from '@gyblos/protocol/control-validation';
import {
  PAYMENT_SESSION,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  UnsentChannelLimitError,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { batchOpeningAbsent } from './batch-opening-proof';
import {
  admitRenewal,
  budget,
  covers,
  fundDeposit,
  renewPoolEntry,
  replacePoolEntry,
  type PoolContext,
} from './batch-pool-authority';
import {
  openPoolStore,
  poolChild,
  poolPaths,
  readPool,
} from './batch-pool-store';
import type {
  BatchBuyerPool,
  BatchPoolEntry,
  BatchPoolOptions,
} from './batch-pool-types';
import { termsFor } from './batch-session-checks';
import { emptyPreparation } from './batch-session-opening-release';
import { inspectBatchSession, storedBatchSession } from './batch-session-state';
import { serial } from './batch-session-store';
import { BATCH_BUYER_CHECKPOINTS } from './constants';

export async function inspectBatchPool(
  paths: BatchPoolOptions['paths'],
  options: { includeLegacy?: boolean } = {},
) {
  const entries = (await readPool(paths, options.includeLegacy ?? true))
    .entries;
  return Promise.all(
    entries.map(async (row) => {
      if (!row.ready) return { ...row, stored: undefined };
      const stored = storedBatchSession(await poolChild(paths, row));
      return { ...row, stored };
    }),
  );
}
export function poolFundingPending(row: BatchPoolEntry) {
  return (
    !row.stored ||
    row.uncertain ||
    row.requestId !== null ||
    row.stored.pending ||
    (row.stored.recoverable &&
      row.stored.snapshot.state !== SESSION_STATES.CLOSED)
  );
}
export async function poolAllowsSellerDeposit(
  paths: BatchPoolOptions['paths'],
  sellerNodeId: string,
  total: string | undefined,
  deposit: string,
) {
  const entries = await inspectBatchPool(paths);
  if (entries.some(poolFundingPending)) return false;
  const unfunded = new Set(
    entries
      .filter(
        (row) =>
          row.stored?.notCreated || row.stored?.empty || row.stored?.released,
      )
      .map((row) => row.terms.sellerNodeId),
  );
  const funds = budget(entries, total, unfunded);
  if (total !== undefined && BigInt(funds.committedAtomic) > BigInt(total))
    return false;
  const existing = entries.find(
    (row) => row.terms.sellerNodeId === sellerNodeId,
  );
  if (
    existing &&
    !existing.stored?.notCreated &&
    !existing.stored?.openingReturned
  )
    return existing.stored?.empty === true;
  return covers(funds.availableAtomic, deposit);
}
async function allocate(context: PoolContext, terms: PaymentSessionTerms) {
  const { options, store, total, rowFor } = context;
  const checked = termsFor(terms);
  let row = store
    .read()
    .entries.find((entry) => entry.terms.sellerNodeId === checked.sellerNodeId);
  if (row && canonicalJson(row.terms) !== canonicalJson(checked)) {
    row = await replacePoolEntry(context, row, checked);
  } else if (row && context.unfunded.has(checked.sellerNodeId)) {
    if (
      !covers(
        budget(store.read().entries, total, context.unfunded).availableAtomic,
        checked.depositAtomic,
      )
    )
      throw new UnsentChannelLimitError(checked.sellerNodeId);
    await fundDeposit(context, checked);
    context.unfunded.delete(checked.sellerNodeId);
  }
  if (!row) {
    const first = store.read().entries[0]?.terms;
    if (
      first &&
      (first.buyer !== checked.buyer ||
        first.buyerNodeId !== checked.buyerNodeId ||
        first.network !== checked.network ||
        first.mint !== checked.mint)
    )
      return sessionFail(SESSION_CODES.BINDING);
    if (
      store.read().entries.length >= BATCH_SESSION_DEFAULTS.maxSessions ||
      !covers(
        budget(store.read().entries, total, context.unfunded).availableAtomic,
        checked.depositAtomic,
      )
    )
      throw new UnsentChannelLimitError(checked.sellerNodeId);
    await fundDeposit(context, checked);
    row = {
      terms: checked,
      legacy: false,
      ready: false,
      uncertain: false,
      requestId: null,
      refundedAtomic: '0',
    };
    const added = row;
    await store.update((next) => {
      next.entries.push(added);
    });
  }
  await store.prepare(row);
  const stored = await inspectBatchSession(poolPaths(options.paths, row));
  if (!stored) return sessionFail(SESSION_CODES.UNVERIFIED);
  return { ...rowFor(checked.sellerNodeId), stored };
}

async function resolve(
  context: PoolContext,
  id: string,
  unsentRequestId?: string,
) {
  const { options, store, rowFor } = context;
  const row = rowFor(id);
  const record = await poolChild(options.paths, row);
  const notCreated = batchOpeningAbsent(record) !== undefined;
  const closed =
    record.state === SESSION_STATES.CLOSED && record.settlement !== null;
  const accepted =
    row.requestId !== null && record.requests[row.requestId]?.accepted === true;
  const pristine =
    record.hints === null &&
    record.opening === null &&
    Object.keys(record.requests).length === 0;
  // The marker precedes begin(), which persists this request before any prompt write.
  const checking =
    unsentRequestId ??
    (record.pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT] === record.channelId
      ? row.requestId
      : undefined);
  const declined =
    row.requestId !== null &&
    record.pending[BATCH_BUYER_CHECKPOINTS.DECLINED_REQUEST] ===
      row.requestId &&
    !Object.hasOwn(record.requests, row.requestId);
  const unsent =
    checking === row.requestId &&
    typeof checking === 'string' &&
    !Object.hasOwn(record.requests, checking) &&
    Object.keys(record.pending).every(
      (key) =>
        key === BATCH_BUYER_CHECKPOINTS.OPENING_SENT ||
        (unsentRequestId !== undefined &&
          key === BATCH_BUYER_CHECKPOINTS.DECLINED_REQUEST &&
          record.pending[key] !== unsentRequestId),
    ) &&
    (pristine ||
      (record.state === SESSION_STATES.OPEN &&
        Object.values(record.requests).every((request) => request.accepted)));
  if (
    !closed &&
    !notCreated &&
    !declined &&
    !unsent &&
    (row.uncertain || row.requestId !== null) &&
    !accepted &&
    !pristine
  )
    return false;
  if (
    row.requestId === null &&
    !row.uncertain &&
    (!closed || row.refundedAtomic === record.settlement!.refundedAtomic)
  ) {
    if (holdsNoDeposit(record)) context.unfunded.add(id);
    return true;
  }
  await store.update((next) => {
    const current = next.entries.find(
      (entry) => entry.terms.sellerNodeId === id,
    )!;
    current.requestId = null;
    current.uncertain = false;
    if (closed) current.refundedAtomic = record.settlement!.refundedAtomic;
  });
  if (holdsNoDeposit(record)) context.unfunded.add(id);
  return true;
}
function holdsNoDeposit(record: Awaited<ReturnType<typeof poolChild>>) {
  return (
    batchOpeningAbsent(record) !== undefined ||
    emptyPreparation(record) ||
    record.released === true
  );
}
async function unfundedRows(
  paths: BatchPoolOptions['paths'],
  store: PoolContext['store'],
) {
  const unfunded = new Set<string>();
  try {
    for (const row of store.read().entries)
      if (holdsNoDeposit(await poolChild(paths, row)))
        unfunded.add(row.terms.sellerNodeId);
  } catch (error) {
    await store.dispose();
    throw error;
  }
  return unfunded;
}
function poolTotal(options: BatchPoolOptions) {
  const total =
    options.totalDepositAtomic === undefined
      ? undefined
      : controlAtomic(options.totalDepositAtomic);
  if (total === '0') return sessionFail();
  return total;
}
export async function openBatchBuyerPool(
  options: BatchPoolOptions,
): Promise<BatchBuyerPool> {
  const total = poolTotal(options);
  const store = await openPoolStore(options.paths, options.now);
  const exclusive = serial();
  const backends = new Map<string, ReturnType<BatchPoolOptions['backend']>>();
  const rowFor = (id: string) => {
    const row = store
      .read()
      .entries.find((entry) => entry.terms.sellerNodeId === controlHex(id));
    if (!row) return sessionFail(SESSION_CODES.BINDING);
    return row;
  };
  const unfunded = await unfundedRows(options.paths, store);
  const context: PoolContext = { options, total, store, rowFor, unfunded };
  return {
    list: () =>
      exclusive(async () => {
        const rows = store.read().entries;
        return Promise.all(
          rows.map(async (row) => {
            const stored = storedBatchSession(
              await poolChild(options.paths, row),
            );
            return { ...row, stored };
          }),
        );
      }),
    allocate: (terms) => exclusive(() => allocate(context, terms)),
    renew: (...args) => exclusive(() => renewPoolEntry(context, ...args)),
    admitRenewal: (...args) => exclusive(() => admitRenewal(context, ...args)),
    begin: (id, requestId) =>
      exclusive(async () => {
        const row = rowFor(id);
        const record = await poolChild(options.paths, row);
        if (batchOpeningAbsent(record))
          return sessionFail(SESSION_CODES.CLOSED);
        if (
          row.requestId !== null ||
          record.pending[BATCH_BUYER_CHECKPOINTS.DECLINED_REQUEST] ===
            requestId ||
          Object.hasOwn(record.requests, requestId)
        )
          return sessionFail(SESSION_CODES.UNVERIFIED);
        await store.update((next) => {
          const row = next.entries.find(
            (entry) => entry.terms.sellerNodeId === id,
          )!;
          row.requestId = controlHex(requestId, PAYMENT_SESSION.requestIdBytes);
          row.uncertain = true;
        });
      }),
    resolve: (id, unsentRequestId) =>
      exclusive(() => resolve(context, id, unsentRequestId)),
    backend: (id) =>
      exclusive(async () => {
        const row = rowFor(id);
        await poolChild(options.paths, row);
        let pending = backends.get(id);
        if (!pending) {
          pending = options.backend(poolPaths(options.paths, row));
          backends.set(id, pending);
          const current = pending;
          void current.catch(() => {
            if (backends.get(id) === current) backends.delete(id);
          });
        }
        return pending;
      }),
    budget: () =>
      exclusive(async () =>
        budget(store.read().entries, total, context.unfunded),
      ),
    availableBalance: (terms, signal) =>
      exclusive(() => poolAvailableBalance(options, terms, signal)),
    dispose: () => exclusive(store.dispose),
  };
}
async function poolAvailableBalance(
  options: BatchPoolOptions,
  terms: PaymentSessionTerms,
  signal: AbortSignal,
) {
  const backend = await options.backend(
    batchPoolChannelPaths(options.paths, terms.sellerNodeId),
  );
  return backend.availableBalance?.(terms, signal) ?? null;
}
