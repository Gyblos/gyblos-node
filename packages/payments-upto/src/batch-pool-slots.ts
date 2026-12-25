import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  batchPoolChannelPaths,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  UnsentChannelLimitError,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { replaceableOpening } from './batch-opening-proof';
import type { PoolContext } from './batch-pool-authority';
import {
  budget,
  covers,
  forgetLive,
  holdsNoDeposit,
  noteLive,
  returnedRow,
} from './batch-pool-live';
import { listedIn, poolChild, readPool, withPrior } from './batch-pool-store';
import type { PoolRecord, PoolRow } from './batch-pool-types';
import { priorBatchSpent, renewalLimitReached } from './batch-session-archive';
import { sameBatchParties } from './batch-session-history';
import { emptyPreparation } from './batch-session-opening-release';
import {
  batchRecordSettled,
  hasRetiredGeneration,
  legacyWithdrawable,
  readBatchRecord,
  storedBatchSession,
} from './batch-session-state';
import type { BatchRecord } from './batch-session-types';

export function unfundedReplaceable(record: BatchRecord) {
  return emptyPreparation(record) || replaceableOpening(record);
}
function closedWithSettlement(record: BatchRecord) {
  return record.state === SESSION_STATES.CLOSED && record.settlement !== null;
}
function adoptableSettlement(record: BatchRecord) {
  return (
    (closedWithSettlement(record) || unfundedReplaceable(record)) &&
    batchRecordSettled(record)
  );
}
async function unlistedJournal(paths: BatchPoolPaths, id: string) {
  const channel = await readBatchRecord(batchPoolChannelPaths(paths, id));
  if (channel) return { record: channel, legacy: false };
  const record = await readBatchRecord(paths.legacy);
  return record?.terms.sellerNodeId === id
    ? { record, legacy: true }
    : undefined;
}
export async function rowlessDepositRefused(
  paths: BatchPoolPaths,
  sellerNodeId: string,
) {
  const record = (await unlistedJournal(paths, sellerNodeId))?.record;
  if (!record) return false;
  return (
    hasRetiredGeneration(record) ||
    !adoptableSettlement(record) ||
    (!emptyPreparation(record) && renewalLimitReached(record))
  );
}
async function freeableRecord(context: PoolContext, row: PoolRow) {
  if (
    row.legacy ||
    !row.ready ||
    row.replacing !== undefined ||
    row.requestId !== null ||
    row.uncertain
  )
    return undefined;
  const record = await poolChild(context.options.paths, row);
  if (!batchRecordSettled(record)) return undefined;
  const returned =
    returnedRow(row, context.live) ||
    (context.live.unfunded.has(row.terms.sellerNodeId) &&
      unfundedReplaceable(record));
  return returned ? record : undefined;
}
async function freeableRow(context: PoolContext) {
  const rows = [...context.store.read().entries].sort(
    (row, next) => row.terms.expiresAt - next.terms.expiresAt,
  );
  let refusing: string | undefined;
  for (const row of rows) {
    const record = await freeableRecord(context, row);
    if (!record) continue;
    if (!storedBatchSession(record).interruptedQuestions)
      return row.terms.sellerNodeId;
    refusing ??= row.terms.sellerNodeId;
  }
  return refusing;
}
export async function slotFor(context: PoolContext, nodeId: string) {
  if (context.store.read().entries.length < BATCH_SESSION_DEFAULTS.maxSessions)
    return undefined;
  const freed = await freeableRow(context);
  if (!freed) throw new UnsentChannelLimitError(nodeId);
  return freed;
}
export async function addRow(
  context: PoolContext,
  row: PoolRow,
  freed: string | undefined,
) {
  await context.store.update((next: PoolRecord) => {
    if (freed !== undefined)
      next.entries = next.entries.filter(
        (entry) => entry.terms.sellerNodeId !== freed,
      );
    next.entries.push(row);
  });
  if (freed === undefined) return;
  forgetLive(context.live, freed);
  context.backends.delete(freed);
}
async function retireLegacy(
  context: PoolContext,
  row: PoolRow,
  record: BatchRecord,
) {
  const id = row.terms.sellerNodeId;
  if (
    !row.legacy ||
    !row.ready ||
    row.requestId !== null ||
    row.uncertain ||
    !legacyWithdrawable(record) ||
    row.refundedAtomic !== record.settlement!.refundedAtomic
  )
    return false;
  await context.store.update((next: PoolRecord) => {
    next.entries = next.entries.filter(
      (entry) => entry.terms.sellerNodeId !== id,
    );
  });
  forgetLive(context.live, id);
  context.backends.delete(id);
  return true;
}
export async function withdrawLegacy(context: PoolContext, id: string) {
  const { options, store, rowFor } = context;
  if (!listedIn(store.read().entries, id)) return false;
  const row = rowFor(id);
  return retireLegacy(context, row, await poolChild(options.paths, row));
}
export async function retiredLegacyTotal(paths: BatchPoolPaths) {
  const record = await readBatchRecord(paths.legacy);
  if (!record?.settlement || !legacyWithdrawable(record)) return undefined;
  if (listedIn((await readPool(paths)).entries, record.terms.sellerNodeId))
    return undefined;
  return {
    chargedAtomic: record.settlement.chargedAtomic,
    refundedAtomic: record.settlement.refundedAtomic,
  };
}
export async function readoptRow(
  context: PoolContext,
  checked: PaymentSessionTerms,
) {
  const id = checked.sellerNodeId;
  const found = await unlistedJournal(context.options.paths, id);
  if (!found) return undefined;
  const { record, legacy } = found;
  const closed = closedWithSettlement(record);
  if (hasRetiredGeneration(record)) throw new UnsentChannelLimitError(id);
  if (!adoptableSettlement(record))
    return sessionFail(SESSION_CODES.UNVERIFIED);
  if (
    !sameBatchParties(record.terms, checked) ||
    checked.expiresAt <= record.terms.expiresAt
  )
    return sessionFail(SESSION_CODES.BINDING);
  if (!emptyPreparation(record) && renewalLimitReached(record))
    throw new UnsentChannelLimitError(id);
  if (
    !covers(
      budget(context.store.read().entries, context.total, context.live)
        .availableAtomic,
      checked.depositAtomic,
    )
  )
    throw new UnsentChannelLimitError(id);
  const freed = await slotFor(context, id);
  const row: PoolRow = {
    terms: record.terms,
    legacy,
    ready: true,
    requestId: null,
    uncertain: false,
    refundedAtomic: closed ? record.settlement!.refundedAtomic : '0',
  };
  withPrior(row, priorBatchSpent(record));
  await addRow(context, row, freed);
  if (holdsNoDeposit(record)) context.live.unfunded.add(id);
  noteLive(context.live, record);
  return context.rowFor(id);
}
