// Restores bounded private session metadata; SDK credentials never leave the financial adapter.
import { lstat } from 'node:fs/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type PaymentSessionTerms,
  type SessionSnapshot,
} from '@gyblos/protocol/payment-session';
import {
  checkPrivatePaymentPaths,
  readPrivateFile,
} from '@gyblos/runtime/private-file';

import { batchOpeningAbsent, returnedOpening } from './batch-opening-proof';
import {
  closedParts,
  cutQuestion,
  priorBatchSpent,
  renewalLimitReached,
} from './batch-session-archive';
import { parseRecord, termsFor } from './batch-session-checks';
import { reserved } from './batch-session-common';
import { rechargedAmounts } from './batch-session-deposit';
import { retiredBatchGeneration } from './batch-session-history';
import { withBatchState } from './batch-session-io';
import { readJournal } from './batch-session-journal';
import { emptyPreparation } from './batch-session-opening-release';
import { requestLimitReached } from './batch-session-released-requests';
import type { BatchPaths, BatchRecord } from './batch-session-types';
import { BATCH_BUYER_CHECKPOINTS } from './constants';

export interface BatchStoredSession {
  terms: PaymentSessionTerms;
  snapshot: SessionSnapshot;
  lastActivity: number;
  archivedProof?: true;
  settled?: true;
  settlementRefundAtomic?: string;
  refundLost?: true;
  settlementChargeAtomic?: string;
  settling?: true;
  closedByOwner?: true;
  interruptedQuestions?: string[];
  partialQuestion?: string;
  renewalLimitReached?: true;
  requestLimitReached?: true;
  pendingRequestId?: string;
  availableBlockSlot?: boolean;
  liveBlockRequests?: string[];
  blockWindow?: number;
  approvedRequestId?: string;
  pending: boolean;
  recoverable: boolean;
  notCreated?: true;
  openingPending?: true;
  openingReturned?: true;
  // A released never-funded opening: terminal for admission, and its buyer may open again.
  released?: true;
  // An empty preparation (released or not): no channel, opening, charge or pending attempt.
  empty?: true;
  priorSpentAtomic?: string;
  retiredSellerNodeIds?: string[];
  settledChannelIds?: string[];
  openSlot?: number;
  recharged?: {
    depositAtomic: string;
    committedAtomic: string;
    pendingAtomic?: string;
    landedAtomic?: string;
  };
}
export function projectRecord(raw: unknown): BatchRecord {
  if (!raw || typeof raw !== 'object' || !('terms' in raw))
    return sessionFail();
  return parseRecord(raw, termsFor(raw.terms));
}
async function readRecord(paths: BatchPaths, generationChannelId?: string) {
  try {
    await lstat(paths.state);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return undefined;
    return sessionFail(SESSION_CODES.UNAVAILABLE);
  }
  try {
    if (!(await checkPrivatePaymentPaths(paths)))
      return sessionFail(SESSION_CODES.UNAVAILABLE);
    const text = await readPrivateFile(
      paths.state,
      BATCH_SESSION_DEFAULTS.stateBytes,
    );
    if (text === undefined) return sessionFail(SESSION_CODES.UNAVAILABLE);
    const record = projectRecord(readJournal(text));
    return {
      record: generationChannelId
        ? retiredBatchGeneration(record, generationChannelId)
        : record,
    };
  } catch {
    return sessionFail(SESSION_CODES.UNAVAILABLE);
  }
}
async function readState(paths: BatchPaths, generationChannelId?: string) {
  try {
    return await withBatchState(paths, () =>
      readRecord(paths, generationChannelId),
    );
  } catch {
    return sessionFail(SESSION_CODES.UNAVAILABLE);
  }
}
export async function readBatchRecord(
  paths: BatchPaths,
  generationChannelId?: string,
) {
  return (await readState(paths, generationChannelId))?.record;
}
export async function inspectBatchSession(
  paths: BatchPaths,
): Promise<BatchStoredSession | undefined> {
  const read = await readState(paths);
  if (!read) return undefined;
  return storedBatchSession(read.record);
}
function endedLastAnswer(
  { state, settlement }: BatchRecord,
  last: BatchRecord['requests'][string] | undefined,
) {
  if (state !== SESSION_STATES.CLOSED || !settlement || !last?.bill)
    return false;
  const charged = BigInt(settlement.chargedAtomic);
  const total = BigInt(last.bill.cumulativeAtomic);
  return (
    charged === total || charged === total - BigInt(last.bill.chargedAtomic)
  );
}
function openQuestion(record: BatchRecord) {
  const partialQuestion =
    record.state === SESSION_STATES.CLOSED
      ? undefined
      : cutQuestion(record)?.questionDigest;
  return partialQuestion ? { partialQuestion } : {};
}
function unfinishedOnChain(record: BatchRecord, unanswered: boolean) {
  return {
    ...(record.state === SESSION_STATES.CLOSING &&
      !unanswered &&
      record.pending[BATCH_BUYER_CHECKPOINTS.CLOSE_SETTLED] && {
        settling: true as const,
      }),
    ...(returnedOpening(record) && { openingReturned: true as const }),
    ...(record.pending[BATCH_BUYER_CHECKPOINTS.CLOSED_BY_OWNER] && {
      closedByOwner: true as const,
    }),
    ...(record.pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT] && {
      openingPending: true as const,
    }),
  };
}
function reachedLimits(record: BatchRecord) {
  return {
    ...(renewalLimitReached(record) && { renewalLimitReached: true as const }),
    ...(requestLimitReached(record) && { requestLimitReached: true as const }),
  };
}

function settledAmounts({ state, settlement }: BatchRecord) {
  return (
    state === SESSION_STATES.CLOSED &&
    settlement !== null && {
      settled: true as const,
      ...(settlement.refundedAtomic !== null && {
        settlementRefundAtomic: settlement.refundedAtomic,
      }),
      settlementChargeAtomic: settlement.chargedAtomic,
      ...(settlement.refundLost && { refundLost: true as const }),
    }
  );
}

interface FundedEntry {
  terms: Pick<PaymentSessionTerms, 'depositAtomic'>;
  stored?: Pick<BatchStoredSession, 'recharged'>;
}
export const entryDeposit = ({ terms, stored }: FundedEntry) =>
  stored?.recharged?.depositAtomic ?? terms.depositAtomic;

export const entryHeld = (entry: FundedEntry) =>
  String(
    BigInt(entryDeposit(entry)) +
      BigInt(entry.stored?.recharged?.landedAtomic ?? '0'),
  );

export const entryCommitted = ({ terms, stored }: FundedEntry) =>
  stored?.recharged?.committedAtomic ?? terms.depositAtomic;

function earlierChannels({ history = [] }: BatchRecord) {
  const retired = history.filter((entry) => entry.retired);
  const retiredSellerNodeIds = [
    ...new Set(retired.map((entry) => entry.terms.sellerNodeId)),
  ];
  const settledChannelIds = history.flatMap((entry) =>
    entry.settlement ? [entry.channelId] : [],
  );
  return {
    ...(retiredSellerNodeIds.length && { retiredSellerNodeIds }),
    ...(settledChannelIds.length && { settledChannelIds }),
  };
}

function pendingSlot(
  record: BatchRecord,
  pending: readonly { requestId: string }[],
) {
  const ids = pending.map((request) => request.requestId);
  const blocks = record.blocks;
  const active =
    record.maxInFlight &&
    blocks &&
    ids.length > 0 &&
    ids.length < record.maxInFlight &&
    record.state === SESSION_STATES.OPEN &&
    ids.every((id) => blocks[id] && !blocks[id].pending);
  return {
    ...(ids.length === 1 && { pendingRequestId: ids[0] }),
    ...(active && { availableBlockSlot: true, liveBlockRequests: ids }),
  };
}

function interruptedApproval(
  record: BatchRecord,
  interrupted: BatchRecord['requests'][string] | undefined,
) {
  return interrupted?.bill &&
    !record.blocks?.[interrupted.requestId] &&
    interrupted.bill.chargedAtomic !== '0' &&
    interrupted.bill.cumulativeAtomic === record.cumulativeAtomic &&
    record.voucher?.maxClaimableAmount === record.cumulativeAtomic
    ? interrupted.requestId
    : undefined;
}

export function storedBatchSession(record: BatchRecord): BatchStoredSession {
  const closed = closedParts(record);
  const interruptedQuestions = [
    ...(record.archive?.questions ?? []),
    ...(record.history ?? []).flatMap(
      (entry) => closedParts(entry)?.questions ?? [],
    ),
    ...(closed?.questions ?? []),
  ];
  const pending = Object.values(record.requests).filter(
    (request) => !request.accepted,
  );
  const interrupted = pending.length === 1 ? pending[0] : undefined;
  const approvedRequestId = interruptedApproval(record, interrupted);
  const notCreated = batchOpeningAbsent(record) !== undefined;
  const nothingOwed =
    closed?.resolved ||
    (!!record.settlement &&
      BigInt(record.settlement.chargedAtomic) >
        BigInt(record.cumulativeAtomic)) ||
    endedLastAnswer(record, interrupted);
  const recoverable =
    !notCreated &&
    !nothingOwed &&
    pending.some(
      (request) =>
        request.bill !== null ||
        !!record.blocks?.[request.requestId]?.pending ||
        !!record.blocks?.[request.requestId]?.accepted,
    );
  // parseRecord validated the settlement channel and deposit totals. Keep shortfalls
  // and outstanding delivery recovery in the active registry.
  const archivedProof =
    record.state === SESSION_STATES.CLOSED &&
    !!record.settlement &&
    (nothingOwed ||
      record.settlement.refundedAtomic === null ||
      record.settlement.chargedAtomic === record.cumulativeAtomic) &&
    !recoverable;
  return {
    ...reachedLimits(record),
    ...(record.maxInFlight && { blockWindow: record.maxInFlight }),
    ...pendingSlot(record, pending),
    ...(approvedRequestId && { approvedRequestId }),
    ...(interruptedQuestions.length && { interruptedQuestions }),
    ...openQuestion(record),
    ...earlierChannels(record),
    ...unfinishedOnChain(record, pending.length > 0),
    ...(archivedProof ? { archivedProof: true as const } : {}),
    ...settledAmounts(record),
    ...rechargedAmounts(record),
    ...(notCreated ? { notCreated: true as const } : {}),
    ...(record.released ? { released: true as const } : {}),
    ...(emptyPreparation(record) ? { empty: true as const } : {}),
    terms: record.terms,
    ...(record.opening && {
      openSlot: record.opening.channelConfig.openSlot,
    }),
    lastActivity: record.lastActivity,
    ...(record.history
      ? { priorSpentAtomic: String(priorBatchSpent(record)) }
      : {}),
    snapshot: {
      channelId: record.channelId,
      state: record.state,
      expiresAt: record.terms.expiresAt,
      cumulativeAtomic: record.cumulativeAtomic,
      reservedAtomic: String(reserved(record)),
    },
    pending:
      !notCreated &&
      record.state !== SESSION_STATES.CLOSED &&
      pending.length > 0,
    recoverable,
  };
}

export function batchSessionSpent({
  snapshot,
  settlementChargeAtomic,
}: BatchStoredSession) {
  return settlementChargeAtomic ?? snapshot.cumulativeAtomic;
}

// Closed with proof, or released never funded: such a session leaves the seller's buyer index.
export function batchSessionUnindexed(stored: BatchStoredSession | undefined) {
  return stored?.archivedProof === true || stored?.released === true;
}
// A session holding nothing (closed with proof, or an empty preparation, released or interrupted before
// its index row) may be found outside the index; its buyer comes back through admission.
export function batchSessionHoldsNothing(
  stored: BatchStoredSession | undefined,
) {
  return batchSessionUnindexed(stored) || stored?.empty === true;
}
export function batchSessionTerminal(stored: BatchStoredSession | undefined) {
  return (
    stored !== undefined &&
    (stored.notCreated === true ||
      stored.released === true ||
      stored.snapshot.state === SESSION_STATES.CLOSED)
  );
}
export function hasRetiredGeneration(record: BatchRecord) {
  return (record.history ?? []).some((entry) => entry.retired);
}
function withdrawalAndRetirementClear(record: BatchRecord) {
  return (
    !Object.hasOwn(record.pending, BATCH_BUYER_CHECKPOINTS.WITHDRAWAL) &&
    !Object.hasOwn(record.pending, BATCH_BUYER_CHECKPOINTS.WITHDRAWAL_INTENT) &&
    !hasRetiredGeneration(record)
  );
}
export function batchRecordSettled(record: BatchRecord) {
  const stored = storedBatchSession(record);
  return (
    !stored.pending &&
    !stored.recoverable &&
    withdrawalAndRetirementClear(record)
  );
}
export function legacyWithdrawable(record: BatchRecord) {
  const stored = storedBatchSession(record);
  return (
    stored.archivedProof === true &&
    batchRecordSettled(record) &&
    stored.interruptedQuestions === undefined &&
    [record, ...(record.history ?? [])].every((generation) =>
      Object.values(generation.requests).every((request) => request.accepted),
    )
  );
}
