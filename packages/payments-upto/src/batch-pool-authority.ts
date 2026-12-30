import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { canonicalJson } from '@gyblos/protocol';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  UnsentChannelLimitError,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import {
  batchOpeningAbsent,
  openingRefused,
  replaceableOpening,
  unfundedOpening,
  unsentOpenings,
} from './batch-opening-proof';
import { budget, covers, noteLive, type PoolLive } from './batch-pool-live';
import {
  openPoolStore,
  poolChild,
  poolPaths,
  withPrior,
} from './batch-pool-store';
import type { BatchPoolOptions, PoolRow } from './batch-pool-types';
import { termsFor } from './batch-session-checks';
import { unlandedAtomic } from './batch-session-deposit';
import { sameBatchParties, workCheckpoints } from './batch-session-history';
import { emptyPreparation } from './batch-session-opening-release';
import { recordedQuestion } from './batch-session-questions';
import type { BatchRecord, UnconfirmedDeposit } from './batch-session-types';
import { BATCH_BUYER_CHECKPOINTS } from './constants';

export interface PoolContext {
  options: BatchPoolOptions;
  total: string | undefined;
  live: PoolLive;
  backends: Map<string, ReturnType<BatchPoolOptions['backend']>>;
  store: Awaited<ReturnType<typeof openPoolStore>>;
  rowFor(id: string): PoolRow;
}
export async function refreshLive(context: PoolContext, id: string) {
  noteLive(
    context.live,
    await poolChild(context.options.paths, context.rowFor(id)),
  );
}
export async function replacePoolEntry(
  context: PoolContext,
  row: PoolRow,
  checked: PaymentSessionTerms,
  maxInFlight: number,
) {
  const { options, store, total, rowFor } = context;
  const old = await poolChild(options.paths, row);
  if (row.requestId || row.uncertain || !replaceableOpening(old))
    return sessionFail(SESSION_CODES.BINDING);
  if (
    !covers(
      budget(store.read().entries, total, context.live).availableAtomic,
      checked.depositAtomic,
    )
  )
    throw new UnsentChannelLimitError(checked.sellerNodeId);
  if (
    !sameBatchParties(row.terms, checked) ||
    checked.expiresAt <= row.terms.expiresAt
  )
    return sessionFail(SESSION_CODES.BINDING);
  await fundDeposit(context, checked);
  await store.update((next) => {
    const replacing = next.entries.find(
      (entry) => entry.terms.sellerNodeId === checked.sellerNodeId,
    )!;
    replacing.terms = checked;
    replacing.ready = false;
    replacing.replacing = old.channelId;
    replacing.refundedAtomic = '0';
  });
  context.live.unfunded.delete(checked.sellerNodeId);
  row = rowFor(checked.sellerNodeId);
  try {
    const backend = await options.backend(poolPaths(options.paths, row));
    if (!backend.renew) return sessionFail(SESSION_CODES.UNAVAILABLE);
    await backend.renew(
      old.channelId,
      checked,
      false,
      false,
      true,
      maxInFlight,
    );
  } finally {
    await store.prepare(row);
    const record = await poolChild(options.paths, rowFor(checked.sellerNodeId));
    if (batchOpeningAbsent(record))
      context.live.unfunded.add(checked.sellerNodeId);
    noteLive(context.live, record);
  }
  return rowFor(checked.sellerNodeId);
}
function mayStillLand(row: PoolRow, record: BatchRecord) {
  return (
    !openingRefused(record) &&
    (row.requestId !== null ||
      (!!record.pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT] &&
        !unsentOpenings.has(record.channelId)) ||
      !!record.pending[BATCH_BUYER_CHECKPOINTS.DECLINED_REQUEST])
  );
}
function rechargesInFlight(record: BatchRecord) {
  return [record, ...(record.history ?? [])].reduce(
    (total, entry) =>
      entry.settlement === null ? total + unlandedAtomic(entry) : total,
    0n,
  );
}
export async function depositsInFlight(
  context: PoolContext,
  sellerNodeId: string,
) {
  let unsigned = 0n;
  const unconfirmed: UnconfirmedDeposit[] = [];
  for (const row of context.store.read().entries) {
    if (context.live.unfunded.has(row.terms.sellerNodeId)) continue;
    const { depositAtomic } = row.terms;
    const record = row.ready
      ? await poolChild(context.options.paths, row)
      : undefined;
    if (record) unsigned += rechargesInFlight(record);
    if (row.terms.sellerNodeId === sellerNodeId) continue;
    if (record && (record.released || batchOpeningAbsent(record))) continue;
    if (!record || record.state === SESSION_STATES.OPENING)
      unsigned += BigInt(depositAtomic);
    else if (
      record.hints &&
      unfundedOpening(record) &&
      mayStillLand(row, record)
    )
      unconfirmed.push({
        channelId: record.channelId,
        depositAtomic,
        openSlot: record.hints.slot,
      });
  }
  return { unsignedAtomic: String(unsigned), unconfirmed };
}
export async function poolAvailableBalance(
  options: BatchPoolOptions,
  terms: PaymentSessionTerms,
  signal: AbortSignal,
  unconfirmed?: readonly UnconfirmedDeposit[],
) {
  const backend = await options.backend(
    batchPoolChannelPaths(options.paths, terms.sellerNodeId),
  );
  return backend.availableBalance?.(terms, signal, unconfirmed) ?? null;
}
export async function spendableAtomic(
  context: PoolContext,
  sellerNodeId: string,
  read: (unconfirmed: readonly UnconfirmedDeposit[]) => Promise<string | null>,
) {
  const held = await depositsInFlight(context, sellerNodeId);
  const balance = await read(held.unconfirmed);
  if (balance === null) return null;
  const free = BigInt(balance) - BigInt(held.unsignedAtomic);
  return String(free > 0n ? free : 0n);
}
export async function fundDeposit(
  context: PoolContext,
  terms: PaymentSessionTerms,
) {
  if (!context.options.fund) return;
  const held = await depositsInFlight(context, terms.sellerNodeId);
  await context.options.fund(terms, held.unsignedAtomic, held.unconfirmed);
}

function renewalSpent(
  record: Awaited<ReturnType<typeof poolChild>>,
  retire: boolean,
) {
  if (record.state === SESSION_STATES.CLOSED && record.settlement)
    return BigInt(record.settlement.chargedAtomic);
  if (retire) return BigInt(record.cumulativeAtomic);
  if (emptyPreparation(record)) return 0n;
  return sessionFail(SESSION_CODES.UNVERIFIED);
}
function checkRenewalLimit(
  context: PoolContext,
  id: string,
  retire: boolean,
  depositAtomic: string,
) {
  if (context.total === undefined) return;
  const entries = context.store.read().entries;
  const others = budget(
    entries.filter((entry) => entry.terms.sellerNodeId !== id),
    context.total,
    context.live,
  );
  const row = entries.find((entry) => entry.terms.sellerNodeId === id);
  const retiring =
    retire && row && !context.live.unfunded.has(id)
      ? BigInt(row.terms.depositAtomic) + (context.live.recharged.get(id) ?? 0n)
      : 0n;
  if (
    BigInt(others.committedAtomic) +
      (context.live.retired.get(id) ?? 0n) +
      retiring +
      BigInt(depositAtomic) >
    BigInt(context.total)
  )
    throw new UnsentChannelLimitError(id);
}
export async function admitRenewal(
  context: PoolContext,
  id: string,
  terms: PaymentSessionTerms,
  retire: boolean,
) {
  context.rowFor(id);
  checkRenewalLimit(context, id, retire, termsFor(terms).depositAtomic);
}
function withdrawalOpen({ settlement, pending }: BatchRecord) {
  return (
    settlement === null &&
    (Object.hasOwn(pending, BATCH_BUYER_CHECKPOINTS.WITHDRAWAL) ||
      Object.hasOwn(pending, BATCH_BUYER_CHECKPOINTS.WITHDRAWAL_INTENT))
  );
}
export async function renewPoolEntry(
  context: PoolContext,
  id: string,
  expectedChannelId: string,
  terms: PaymentSessionTerms,
  retire: boolean,
  maxInFlight?: number,
) {
  const { options, store, rowFor } = context;
  const checked = termsFor(terms);
  const row = rowFor(id);
  const old = await poolChild(options.paths, row);
  if (
    canonicalJson(row.terms) === canonicalJson(checked) &&
    row.ready &&
    old.history?.at(-1)?.channelId === expectedChannelId
  ) {
    if (maxInFlight !== undefined && maxInFlight !== (old.maxInFlight ?? 1))
      return sessionFail(SESSION_CODES.BINDING);
    return;
  }
  const unsent =
    row.requestId !== null &&
    !recordedQuestion(old, row.requestId) &&
    workCheckpoints(old).length === 0;
  if (
    ((row.requestId !== null || row.uncertain) && !unsent) ||
    old.state === SESSION_STATES.CLOSING ||
    withdrawalOpen(old) ||
    old.channelId !== expectedChannelId ||
    checked.sellerNodeId !== row.terms.sellerNodeId ||
    !sameBatchParties(row.terms, checked) ||
    checked.expiresAt <= row.terms.expiresAt
  )
    return sessionFail(SESSION_CODES.BINDING);
  const prior = BigInt(row.priorSpentAtomic ?? '0') + renewalSpent(old, retire);
  checkRenewalLimit(context, id, retire, checked.depositAtomic);
  await fundDeposit(context, checked);
  await store.update((next) => {
    const entry = next.entries.find((each) => each.terms.sellerNodeId === id)!;
    entry.terms = checked;
    entry.ready = false;
    if (old.channelId) entry.replacing = old.channelId;
    entry.refundedAtomic = '0';
    entry.requestId = null;
    entry.uncertain = false;
    withPrior(entry, prior);
  });
  context.live.unfunded.delete(id);
  let failure: unknown;
  try {
    const backend = await options.backend(poolPaths(options.paths, rowFor(id)));
    if (!backend.renew) return sessionFail(SESSION_CODES.UNAVAILABLE);
    await backend.renew(
      old.channelId,
      checked,
      false,
      retire,
      true,
      maxInFlight,
    );
  } catch (error) {
    failure = error;
  }
  await store.prepare(rowFor(id)).catch((error: unknown) => {
    if (failure === undefined) throw error;
  });
  await refreshLive(context, id).catch((error: unknown) => {
    if (failure === undefined) throw error;
  });
  if (unsent && rowFor(id).ready)
    await store.update((next) => {
      const entry = next.entries.find(
        (each) => each.terms.sellerNodeId === id,
      )!;
      entry.requestId = row.requestId;
      entry.uncertain = true;
    });
  if (failure !== undefined) throw failure;
}
