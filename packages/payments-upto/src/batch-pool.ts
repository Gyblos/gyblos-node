// Shared deposit authority counts spent plus still-committed funds; only proved refunds return credit.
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

import { batchOpeningAbsent, replaceableOpening } from './batch-opening-proof';
import {
  admitRenewal,
  fundDeposit,
  refreshLive,
  renewPoolEntry,
  replacePoolEntry,
  type PoolContext,
} from './batch-pool-authority';
import {
  budget,
  covers,
  holdsNoDeposit,
  noteLive,
  poolLive,
  returnedRow,
} from './batch-pool-live';
import { addRow, readoptRow, retireLegacy, slotFor } from './batch-pool-slots';
import {
  listedIn,
  openPoolStore,
  poolChild,
  poolPaths,
  readPool,
  retiredLegacy,
} from './batch-pool-store';
import type {
  BatchBuyerPool,
  BatchPoolEntry,
  BatchPoolOptions,
  PoolRow,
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
  const funds = budget(entries, total, await poolLive(paths, entries));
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
export async function poolRenewalFits(
  paths: BatchPoolOptions['paths'],
  sellerNodeId: string,
  total: string | undefined,
  deposit: string,
) {
  if (total === undefined) return true;
  const entries = await inspectBatchPool(paths);
  if (entries.some((row) => !row.ready)) return false;
  const live = await poolLive(paths, entries);
  const others = budget(
    entries.filter((row) => row.terms.sellerNodeId !== sellerNodeId),
    total,
    live,
  );
  return (
    BigInt(others.committedAtomic) +
      (live.retired.get(sellerNodeId) ?? 0n) +
      BigInt(deposit) <=
    BigInt(total)
  );
}
function checkBinding(context: PoolContext, checked: PaymentSessionTerms) {
  const first = context.store.read().entries[0]?.terms;
  if (
    first &&
    (first.buyer !== checked.buyer ||
      first.buyerNodeId !== checked.buyerNodeId ||
      first.network !== checked.network ||
      first.mint !== checked.mint)
  )
    return sessionFail(SESSION_CODES.BINDING);
}
async function changeTerms(
  context: PoolContext,
  row: PoolRow,
  checked: PaymentSessionTerms,
) {
  const old = await poolChild(context.options.paths, row);
  if (
    row.legacy ||
    replaceableOpening(old) ||
    !(returnedRow(row, context.live) || emptyPreparation(old))
  )
    return replacePoolEntry(context, row, checked);
  await renewPoolEntry(
    context,
    checked.sellerNodeId,
    old.channelId,
    checked,
    false,
  );
  return context.rowFor(checked.sellerNodeId);
}
async function allocate(context: PoolContext, terms: PaymentSessionTerms) {
  const { options, store, total, rowFor } = context;
  const checked = termsFor(terms);
  const find = () =>
    store
      .read()
      .entries.find(
        (entry) => entry.terms.sellerNodeId === checked.sellerNodeId,
      );
  let row = find();
  if (!row) {
    checkBinding(context, checked);
    row = await readoptRow(context, checked);
  }
  if (row && canonicalJson(row.terms) !== canonicalJson(checked)) {
    row = await changeTerms(context, row, checked);
  } else if (row && context.live.unfunded.has(checked.sellerNodeId)) {
    if (
      !covers(
        budget(store.read().entries, total, context.live).availableAtomic,
        checked.depositAtomic,
      )
    )
      throw new UnsentChannelLimitError(checked.sellerNodeId);
    await fundDeposit(context, checked);
    context.live.unfunded.delete(checked.sellerNodeId);
  }
  if (!row) {
    const freed = await slotFor(context, checked.sellerNodeId);
    if (
      !covers(
        budget(store.read().entries, total, context.live).availableAtomic,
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
    await addRow(context, row, freed);
  }
  await store.prepare(row);
  await refreshLive(context, checked.sellerNodeId);
  const stored = await inspectBatchSession(poolPaths(options.paths, row));
  if (!stored) return sessionFail(SESSION_CODES.UNVERIFIED);
  return { ...rowFor(checked.sellerNodeId), stored };
}

async function withdrawLegacy(context: PoolContext, id: string) {
  const { options, store, rowFor } = context;
  if (!listedIn(store.read().entries, id)) return false;
  const row = rowFor(id);
  return retireLegacy(context, row, await poolChild(options.paths, row));
}
async function resolve(
  context: PoolContext,
  id: string,
  unsentRequestId?: string,
) {
  const { options, store, rowFor } = context;
  if (!listedIn(store.read().entries, id)) return true;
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
  noteLive(context.live, record);
  if (
    row.requestId === null &&
    !row.uncertain &&
    (!closed || row.refundedAtomic === record.settlement!.refundedAtomic)
  ) {
    if (holdsNoDeposit(record)) context.live.unfunded.add(id);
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
  if (holdsNoDeposit(record)) context.live.unfunded.add(id);
  return true;
}
async function liveRows(
  paths: BatchPoolOptions['paths'],
  store: PoolContext['store'],
) {
  try {
    return await poolLive(paths, store.read().entries);
  } catch (error) {
    await store.dispose();
    throw error;
  }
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
  const live = await liveRows(options.paths, store);
  const context: PoolContext = {
    options,
    total,
    store,
    rowFor,
    live,
    backends,
  };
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
    withdrawLegacy: (id) => exclusive(() => withdrawLegacy(context, id)),
    retiredLegacy: (id) =>
      exclusive(() => retiredLegacy(options.paths, store, id)),
    backend: (id) => exclusive(() => cachedBackend(context, id)),
    budget: () =>
      exclusive(async () => budget(store.read().entries, total, context.live)),
    availableBalance: (terms, signal) =>
      exclusive(() => poolAvailableBalance(options, terms, signal)),
    dispose: () => exclusive(store.dispose),
  };
}
async function cachedBackend(context: PoolContext, id: string) {
  const { options, backends } = context;
  const row = context.rowFor(id);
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
