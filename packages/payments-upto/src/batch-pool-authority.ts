import { canonicalJson } from '@gyblos/protocol';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  UnsentChannelLimitError,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { batchOpeningAbsent, replaceableOpening } from './batch-opening-proof';
import {
  openPoolStore,
  poolChild,
  poolPaths,
  withPrior,
} from './batch-pool-store';
import type { BatchPoolOptions, PoolRow } from './batch-pool-types';
import { termsFor } from './batch-session-checks';
import { sameBatchParties } from './batch-session-history';
import { storedBatchSession } from './batch-session-state';
import { BATCH_BUYER_CHECKPOINTS } from './constants';

export function budget(
  entries: PoolRow[],
  total: string | undefined,
  unfunded: ReadonlySet<string>,
) {
  const committed = entries.reduce(
    (sum, entry) =>
      sum +
      BigInt(entry.terms.depositAtomic) -
      (unfunded.has(entry.terms.sellerNodeId)
        ? BigInt(entry.terms.depositAtomic)
        : BigInt(entry.refundedAtomic)) +
      BigInt(entry.priorSpentAtomic ?? '0'),
    0n,
  );
  return {
    committedAtomic: String(committed),
    availableAtomic:
      total === undefined
        ? null
        : String(committed >= BigInt(total) ? 0n : BigInt(total) - committed),
  };
}
export function covers(available: string | null, deposit: string) {
  return available === null || BigInt(available) >= BigInt(deposit);
}
export interface PoolContext {
  options: BatchPoolOptions;
  total: string | undefined;
  unfunded: Set<string>;
  store: Awaited<ReturnType<typeof openPoolStore>>;
  rowFor(id: string): PoolRow;
}
export async function replacePoolEntry(
  context: PoolContext,
  row: PoolRow,
  checked: PaymentSessionTerms,
) {
  const { options, store, total, rowFor } = context;
  const old = await poolChild(options.paths, row);
  if (row.requestId || row.uncertain || !replaceableOpening(old))
    return sessionFail(SESSION_CODES.BINDING);
  if (
    !covers(
      budget(store.read().entries, total, context.unfunded).availableAtomic,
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
  context.unfunded.delete(checked.sellerNodeId);
  row = rowFor(checked.sellerNodeId);
  try {
    const backend = await options.backend(poolPaths(options.paths, row));
    if (!backend.renew) return sessionFail(SESSION_CODES.UNAVAILABLE);
    await backend.renew(old.channelId, checked, total, false, false, true);
  } finally {
    await store.prepare(row);
    if (
      batchOpeningAbsent(
        await poolChild(options.paths, rowFor(checked.sellerNodeId)),
      )
    )
      context.unfunded.add(checked.sellerNodeId);
  }
  return rowFor(checked.sellerNodeId);
}
async function inFlightAtomic(context: PoolContext, sellerNodeId: string) {
  let total = 0n;
  for (const row of context.store.read().entries) {
    if (
      row.terms.sellerNodeId === sellerNodeId ||
      context.unfunded.has(row.terms.sellerNodeId)
    )
      continue;
    const stored = row.ready
      ? storedBatchSession(await poolChild(context.options.paths, row))
      : undefined;
    if (
      !stored ||
      (stored.snapshot.state === SESSION_STATES.OPENING &&
        !stored.notCreated &&
        !stored.released)
    )
      total += BigInt(row.terms.depositAtomic);
  }
  return String(total);
}
export async function fundDeposit(
  context: PoolContext,
  terms: PaymentSessionTerms,
) {
  if (!context.options.fund) return;
  await context.options.fund(
    terms,
    await inFlightAtomic(context, terms.sellerNodeId),
  );
}

function renewalSpent(
  record: Awaited<ReturnType<typeof poolChild>>,
  retire: boolean,
) {
  if (retire) return BigInt(record.cumulativeAtomic);
  if (record.state === SESSION_STATES.CLOSED && record.settlement)
    return BigInt(record.settlement.chargedAtomic);
  return sessionFail(SESSION_CODES.UNVERIFIED);
}
function checkRenewalLimit(
  context: PoolContext,
  id: string,
  prior: bigint,
  depositAtomic: string,
) {
  const others = budget(
    context.store
      .read()
      .entries.filter((entry) => entry.terms.sellerNodeId !== id),
    context.total,
    context.unfunded,
  );
  if (
    context.total !== undefined &&
    BigInt(others.committedAtomic) + prior + BigInt(depositAtomic) >
      BigInt(context.total)
  )
    throw new UnsentChannelLimitError(id);
}
export async function admitRenewal(
  context: PoolContext,
  id: string,
  terms: PaymentSessionTerms,
  spentAtomic: string,
) {
  const row = context.rowFor(id);
  const prior = BigInt(row.priorSpentAtomic ?? '0') + BigInt(spentAtomic);
  checkRenewalLimit(context, id, prior, termsFor(terms).depositAtomic);
}
export async function renewPoolEntry(
  context: PoolContext,
  id: string,
  expectedChannelId: string,
  terms: PaymentSessionTerms,
  retire: boolean,
) {
  const { options, store, total, rowFor } = context;
  const checked = termsFor(terms);
  const row = rowFor(id);
  const old = await poolChild(options.paths, row);
  if (
    canonicalJson(row.terms) === canonicalJson(checked) &&
    row.ready &&
    old.history?.at(-1)?.channelId === expectedChannelId
  )
    return;
  const unsent =
    row.requestId !== null &&
    !Object.hasOwn(old.requests, row.requestId) &&
    Object.keys(old.pending).length === 0;
  if (
    ((row.requestId !== null || row.uncertain) && !unsent) ||
    old.state === SESSION_STATES.CLOSING ||
    Object.hasOwn(old.pending, BATCH_BUYER_CHECKPOINTS.WITHDRAWAL) ||
    Object.hasOwn(old.pending, BATCH_BUYER_CHECKPOINTS.WITHDRAWAL_INTENT) ||
    old.channelId !== expectedChannelId ||
    checked.sellerNodeId !== row.terms.sellerNodeId ||
    !sameBatchParties(row.terms, checked) ||
    checked.expiresAt <= row.terms.expiresAt
  )
    return sessionFail(SESSION_CODES.BINDING);
  const prior = BigInt(row.priorSpentAtomic ?? '0') + renewalSpent(old, retire);
  checkRenewalLimit(context, id, prior, checked.depositAtomic);
  await fundDeposit(context, checked);
  await store.update((next) => {
    const entry = next.entries.find((each) => each.terms.sellerNodeId === id)!;
    entry.terms = checked;
    entry.ready = false;
    entry.replacing = old.channelId;
    entry.refundedAtomic = '0';
    entry.requestId = null;
    entry.uncertain = false;
    withPrior(entry, prior);
  });
  context.unfunded.delete(id);
  let failure: unknown;
  try {
    const backend = await options.backend(poolPaths(options.paths, rowFor(id)));
    if (!backend.renew) return sessionFail(SESSION_CODES.UNAVAILABLE);
    await backend.renew(old.channelId, checked, undefined, false, retire, true);
  } catch (error) {
    failure = error;
  }
  await store.prepare(rowFor(id)).catch((error: unknown) => {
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
