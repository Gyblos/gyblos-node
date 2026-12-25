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

import { blockCharge } from './batch-block-state';
import { batchOpeningAbsent, returnedOpening } from './batch-opening-proof';
import { parseRecord, termsFor } from './batch-session-checks';
import { reserved } from './batch-session-common';
import { committedDeposit, confirmedDeposit } from './batch-session-deposit';
import { retiredBatchGeneration } from './batch-session-history';
import { withBatchState } from './batch-session-io';
import { emptyPreparation } from './batch-session-opening-release';
import { requestLimitReached } from './batch-session-released-requests';
import type { BatchPaths, BatchRecord } from './batch-session-types';
import { BATCH_BUYER_CHECKPOINTS, BATCH_RENEWAL_STATE } from './constants';

export interface BatchStoredSession {
  terms: PaymentSessionTerms;
  snapshot: SessionSnapshot;
  lastActivity: number;
  archivedProof?: true;
  settled?: true;
  settlementRefundAtomic?: string;
  settlementChargeAtomic?: string;
  settling?: true;
  interruptedQuestions?: string[];
  partialQuestion?: string;
  renewalLimitReached?: true;
  requestLimitReached?: true;
  pendingRequestId?: string;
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
  recharged?: {
    depositAtomic: string;
    committedAtomic: string;
    pendingAtomic?: string;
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
    const record = projectRecord(JSON.parse(text));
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
export function renewalFull(record: BatchRecord, closingBytes = 0) {
  const unsettledRetired = (record.history ?? []).filter(
    (entry) => entry.retired && entry.settlement === null,
  ).length;
  return (
    (record.history?.length ?? 0) >= BATCH_RENEWAL_STATE.maxHistory ||
    Buffer.byteLength(JSON.stringify(record)) +
      BATCH_RENEWAL_STATE.generationBytes +
      closingBytes +
      unsettledRetired * BATCH_RENEWAL_STATE.retiredWithdrawalBytes >
      BATCH_SESSION_DEFAULTS.stateBytes
  );
}
export function renewalLimitReached(record: BatchRecord) {
  return renewalFull(
    record,
    record.state === SESSION_STATES.CLOSED
      ? 0
      : BATCH_RENEWAL_STATE.closingBytes,
  );
}
type Generation = BatchRecord | NonNullable<BatchRecord['history']>[number];
function unfinishedParts(record: Generation) {
  const pending = Object.values(record.requests).filter(
    (request) => !request.accepted,
  );
  return pending.length === 1
    ? record.blocks?.[pending[0]!.requestId]
    : undefined;
}
function cutQuestion(record: Generation) {
  const progress = unfinishedParts(record);
  return progress && blockCharge(progress) > 0n ? progress : undefined;
}
function chargedQuestion(record: Generation) {
  const cut = cutQuestion(record);
  return cut &&
    record.state === SESSION_STATES.CLOSED &&
    record.settlement?.transaction &&
    BigInt(record.settlement.chargedAtomic) > BigInt(cut.baseAtomic)
    ? cut.questionDigest
    : undefined;
}
function owesNoPart(record: Generation) {
  const parts = unfinishedParts(record);
  const part = parts?.pending;
  return (
    record.state === SESSION_STATES.CLOSED &&
    !!record.settlement?.transaction &&
    parts?.questionDigest !== undefined &&
    !!part &&
    (part.intent.terminal || part.voucher === null) &&
    record.settlement.chargedAtomic ===
      (parts.accepted?.bill.cumulativeAtomic ?? parts.baseAtomic)
  );
}
function settledQuestion(record: Generation) {
  return record.settlement?.chargedAtomic === record.cumulativeAtomic &&
    record.voucher?.maxClaimableAmount === record.cumulativeAtomic
    ? chargedQuestion(record)
    : undefined;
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
      settlementRefundAtomic: settlement.refundedAtomic,
      settlementChargeAtomic: settlement.chargedAtomic,
    }
  );
}

function rechargedAmounts(record: BatchRecord) {
  if (!record.topUps) return undefined;
  const { settlement, topUps } = record;
  const pendingAtomic = settlement ? undefined : topUps.inFlight?.amountAtomic;
  return {
    recharged: {
      depositAtomic: settlement
        ? String(
            BigInt(settlement.chargedAtomic) +
              BigInt(settlement.refundedAtomic),
          )
        : confirmedDeposit(record),
      committedAtomic: String(committedDeposit(record)),
      ...(pendingAtomic && { pendingAtomic }),
    },
  };
}

interface FundedEntry {
  terms: Pick<PaymentSessionTerms, 'depositAtomic'>;
  stored?: Pick<BatchStoredSession, 'recharged'>;
}
export const entryDeposit = ({ terms, stored }: FundedEntry) =>
  stored?.recharged?.depositAtomic ?? terms.depositAtomic;

export const entryCommitted = ({ terms, stored }: FundedEntry) =>
  stored?.recharged?.committedAtomic ?? terms.depositAtomic;

export function storedBatchSession(record: BatchRecord): BatchStoredSession {
  const partial = settledQuestion(record);
  const interruptedQuestions = [...(record.history ?? []), record].flatMap(
    (entry) => chargedQuestion(entry) ?? [],
  );
  const retiredSellerNodeIds = [
    ...new Set(
      (record.history ?? []).flatMap((entry) =>
        entry.retired ? [entry.terms.sellerNodeId] : [],
      ),
    ),
  ];
  const pending = Object.values(record.requests).filter(
    (request) => !request.accepted,
  );
  const interrupted = pending.length === 1 ? pending[0] : undefined;
  const approvedRequestId =
    interrupted?.bill &&
    !record.blocks?.[interrupted.requestId] &&
    interrupted.bill.chargedAtomic !== '0' &&
    interrupted.bill.cumulativeAtomic === record.cumulativeAtomic &&
    record.voucher?.maxClaimableAmount === record.cumulativeAtomic
      ? interrupted.requestId
      : undefined;
  const notCreated = batchOpeningAbsent(record) !== undefined;
  const nothingOwed = owesNoPart(record);
  const recoverable =
    !notCreated &&
    !partial &&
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
    !!record.settlement?.transaction &&
    (nothingOwed ||
      record.settlement.chargedAtomic === record.cumulativeAtomic) &&
    !recoverable;
  return {
    ...reachedLimits(record),
    ...(interrupted && { pendingRequestId: interrupted.requestId }),
    ...(approvedRequestId && { approvedRequestId }),
    ...(interruptedQuestions.length && { interruptedQuestions }),
    ...openQuestion(record),
    ...(retiredSellerNodeIds.length && { retiredSellerNodeIds }),
    ...unfinishedOnChain(record, pending.length > 0),
    ...(archivedProof ? { archivedProof: true as const } : {}),
    ...settledAmounts(record),
    ...rechargedAmounts(record),
    ...(notCreated ? { notCreated: true as const } : {}),
    ...(record.released ? { released: true as const } : {}),
    ...(emptyPreparation(record) ? { empty: true as const } : {}),
    terms: record.terms,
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

export function priorBatchSpent(record: BatchRecord): bigint {
  return (record.history ?? []).reduce(
    (total, entry) =>
      total +
      BigInt(
        entry.settlement?.chargedAtomic ??
          (entry.retired ? entry.cumulativeAtomic : '0'),
      ),
    0n,
  );
}
export function watermarkBatchSpent(record: BatchRecord): bigint {
  return (record.history ?? []).reduce(
    (total, entry) =>
      total +
      BigInt(
        entry.retired
          ? entry.cumulativeAtomic
          : (entry.settlement?.chargedAtomic ?? '0'),
      ),
    0n,
  );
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
