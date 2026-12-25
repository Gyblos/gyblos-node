// Validates local never-created evidence without converting an unfunded reservation into a refund.
import { createHash } from 'node:crypto';

import {
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  isSignature,
} from '@solana/kit';

import {
  controlAddress,
  controlAtomic,
  controlHex,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  returnsDeposit,
  SESSION_CODES,
  sessionFail,
} from '@gyblos/protocol/payment-session';

import { hasQuestions } from './batch-session-questions';
import type { BatchRecord } from './batch-session-types';
import {
  BATCH_BUYER_CHECKPOINTS,
  BATCH_OPENING_FAILURE,
  OPENING_REFUSED_PREFIX,
  type BatchOpeningFailureReason,
} from './constants';

export interface BatchOpeningAbsence {
  channelId: string;
  messageDigest: string;
  blockhash: string;
  openSlot: string;
  lastValidBlockHeight: string;
  checkedSlot: string;
  blockHeight: string;
}
export function openingMessage(record: BatchRecord) {
  if (record.opening)
    return Uint8Array.from(
      getTransactionDecoder().decode(
        Buffer.from(record.opening.deposit.transaction, 'base64'),
      ).messageBytes,
    );
  const saved = record.pending[BATCH_BUYER_CHECKPOINTS.OPENING_TRANSACTION];
  if (!saved) return sessionFail(SESSION_CODES.UNVERIFIED);
  const row = controlObject(JSON.parse(saved), ['message', 'signature']);
  if (typeof row.message !== 'string')
    return sessionFail(SESSION_CODES.UNVERIFIED);
  const bytes = Buffer.from(row.message, 'base64');
  if (!bytes.length || bytes.toString('base64') !== row.message)
    return sessionFail(SESSION_CODES.UNVERIFIED);
  return Uint8Array.from(bytes);
}
export const openingDigest = (message: Uint8Array) =>
  createHash('sha256').update(message).digest('hex');
export interface BatchOpeningFailure {
  channelId: string;
  messageDigest: string;
  signature: string;
  slot: string;
  reason: BatchOpeningFailureReason;
}
type BatchOpeningProof = BatchOpeningAbsence | BatchOpeningFailure;
export function isOpeningFailure(
  proof: BatchOpeningProof,
): proof is BatchOpeningFailure {
  return 'signature' in proof;
}
function failedOpening(
  record: BatchRecord,
  value: unknown,
): BatchOpeningFailure {
  const row = controlObject(value, [
    'channelId',
    'messageDigest',
    'signature',
    'slot',
    'reason',
  ]);
  if (
    typeof row.signature !== 'string' ||
    (row.reason !== BATCH_OPENING_FAILURE.FEE_PAYER_RENT &&
      row.reason !== BATCH_OPENING_FAILURE.FAILED)
  )
    return sessionFail(SESSION_CODES.UNVERIFIED);
  const proof: BatchOpeningFailure = {
    channelId: controlAddress(row.channelId),
    messageDigest: controlHex(row.messageDigest),
    signature: row.signature,
    slot: controlAtomic(row.slot),
    reason: row.reason,
  };
  if (
    !unfundedOpening(record) ||
    record.channelId !== proof.channelId ||
    proof.messageDigest !== openingDigest(openingMessage(record)) ||
    !isSignature(proof.signature)
  )
    return sessionFail(SESSION_CODES.UNVERIFIED);
  return proof;
}
export function batchOpeningAbsent(
  record: BatchRecord,
): BatchOpeningProof | undefined {
  const saved = record.pending[BATCH_BUYER_CHECKPOINTS.OPENING_ABSENT];
  if (!saved) return undefined;
  const parsed: unknown = JSON.parse(saved);
  if (typeof parsed === 'object' && parsed !== null && 'signature' in parsed)
    return failedOpening(record, parsed);
  const row = controlObject(parsed, [
    'channelId',
    'messageDigest',
    'blockhash',
    'openSlot',
    'lastValidBlockHeight',
    'checkedSlot',
    'blockHeight',
  ]);
  const proof: BatchOpeningAbsence = {
    channelId: controlAddress(row.channelId),
    messageDigest: controlHex(row.messageDigest),
    blockhash: controlAddress(row.blockhash),
    openSlot: controlAtomic(row.openSlot),
    lastValidBlockHeight: controlAtomic(row.lastValidBlockHeight),
    checkedSlot: controlAtomic(row.checkedSlot),
    blockHeight: controlAtomic(row.blockHeight),
  };
  const message = openingMessage(record);
  if (
    !record.hints ||
    !unfundedOpening(record) ||
    record.channelId !== proof.channelId ||
    proof.messageDigest !== openingDigest(message) ||
    record.hints.blockhash !== proof.blockhash ||
    record.hints.slot !== proof.openSlot ||
    record.hints.lastValidBlockHeight !== proof.lastValidBlockHeight ||
    BigInt(proof.checkedSlot) < BigInt(proof.openSlot) ||
    BigInt(proof.blockHeight) <= BigInt(proof.lastValidBlockHeight) ||
    getCompiledTransactionMessageDecoder().decode(message).lifetimeToken !==
      proof.blockhash
  )
    return sessionFail(SESSION_CODES.UNVERIFIED);
  return proof;
}

export function absentSinceSlot(record: BatchRecord) {
  const proof = batchOpeningAbsent(record);
  if (!proof) return sessionFail(SESSION_CODES.UNVERIFIED);
  return BigInt(isOpeningFailure(proof) ? proof.slot : proof.checkedSlot);
}

export const unsentOpenings = new Set<string>();
export const refusedOpeningMark = (channelId: string) =>
  OPENING_REFUSED_PREFIX + channelId;
export function openingRefused({ pending, channelId }: BatchRecord) {
  return (
    pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT] ===
    refusedOpeningMark(channelId)
  );
}
export function openingClaimed(record: BatchRecord) {
  return (
    openingRefused(record) ||
    record.pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT] === record.channelId
  );
}
export function returnedOpening(record: BatchRecord) {
  return (
    !!record.pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT] &&
    !!record.settlement &&
    returnsDeposit(record.settlement, record.terms.depositAtomic) &&
    record.cumulativeAtomic === '0' &&
    !hasQuestions(record)
  );
}
export function replaceableOpening(record: BatchRecord) {
  return !!batchOpeningAbsent(record) || returnedOpening(record);
}
export function unfundedOpening(record: BatchRecord) {
  return (
    !record.settlement &&
    !record.closing &&
    record.cumulativeAtomic === '0' &&
    !record.folded &&
    Object.values(record.requests).every(
      (request) => !request.accepted && request.bill === null,
    ) &&
    !record.pending[BATCH_BUYER_CHECKPOINTS.WITHDRAWAL] &&
    !record.pending[BATCH_BUYER_CHECKPOINTS.WITHDRAWAL_INTENT]
  );
}
