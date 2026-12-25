// Flat, bounded closed generations retain financial proof and spent authority without recursive journals.
import { canonicalJson } from '@gyblos/protocol';
import {
  PAYMENT_SESSION,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { batchOpeningAbsent } from './batch-opening-proof';
import { findQuestion, QUESTION } from './batch-session-questions';
import type { BatchGeneration, BatchRecord } from './batch-session-types';
import {
  BATCH_BLOCK_STATE,
  BATCH_BUYER_CHECKPOINTS,
  BATCH_RENEWAL_STATE,
} from './constants';

export function sameBatchParties(
  previous: PaymentSessionTerms,
  next: PaymentSessionTerms,
) {
  return (
    canonicalJson({
      ...previous,
      depositAtomic: next.depositAtomic,
      expiresAt: next.expiresAt,
    }) === canonicalJson(next)
  );
}

export function compatibleBuyerGeneration(
  previous: PaymentSessionTerms,
  next: PaymentSessionTerms,
) {
  return sameBatchParties(
    {
      ...previous,
      owner: next.owner,
      sellerNodeId: next.sellerNodeId,
      authorizer: next.authorizer,
      payTo: next.payTo,
      feePayer: next.feePayer,
    },
    next,
  );
}
export function workCheckpoints({ pending }: Pick<BatchRecord, 'pending'>) {
  return Object.keys(pending).filter(
    (key) => key !== BATCH_BUYER_CHECKPOINTS.CLOSED_BY_OWNER,
  );
}
const notAsked = (record: BatchRecord, requestId: string) =>
  findQuestion(record, requestId, [record]).kind === QUESTION.NONE;
export function retirableGeneration(record: BatchRecord) {
  return (
    record.state === SESSION_STATES.OPEN &&
    record.channelId !== '' &&
    record.opening !== null &&
    record.closing === null &&
    record.settlement === null &&
    workCheckpoints(record).every(
      (key) =>
        key === BATCH_BUYER_CHECKPOINTS.DECLINED_REQUEST &&
        notAsked(record, record.pending[key]!),
    ) &&
    Object.values(record.requests).every((request) => request.accepted) &&
    Object.values(record.blocks ?? {}).every((progress) => !progress.pending)
  );
}

export function isRecoverableGeneration(generation: BatchGeneration) {
  return generation.retired === true || !!batchOpeningAbsent(generation);
}
export function retiredBatchGeneration(
  record: BatchRecord,
  channelId: string,
): BatchRecord {
  const entry = record.history?.find(
    (generation) =>
      isRecoverableGeneration(generation) && generation.channelId === channelId,
  );
  if (!entry) return sessionFail(SESSION_CODES.UNVERIFIED);
  const { retired: _retired, ...generation } = entry;
  return generation;
}
function retiredRecoveryPending(record: BatchRecord) {
  return Object.entries(record.pending).every(
    ([key, requestId]) =>
      (key === BATCH_BUYER_CHECKPOINTS.DECLINED_REQUEST &&
        notAsked(record, requestId)) ||
      key === BATCH_BUYER_CHECKPOINTS.WITHDRAWAL ||
      key === BATCH_BUYER_CHECKPOINTS.WITHDRAWAL_INTENT,
  );
}
export function recoverableRetiredGeneration(record: BatchRecord) {
  const inactive =
    record.channelId !== '' &&
    record.opening !== null &&
    record.closing === null &&
    Object.values(record.requests).every((request) => request.accepted) &&
    Object.values(record.blocks ?? {}).every((progress) => !progress.pending) &&
    retiredRecoveryPending(record);
  if (
    record.state === SESSION_STATES.OPEN ||
    record.state === SESSION_STATES.CLOSING
  )
    return inactive && record.settlement === null;
  return (
    inactive &&
    record.state === SESSION_STATES.CLOSED &&
    record.settlement !== null
  );
}
export function batchGenerationChannelIds(record: BatchRecord): string[] {
  return [
    record.channelId,
    ...(record.history ?? [])
      .filter(isRecoverableGeneration)
      .map((entry) => entry.channelId),
  ];
}

export function parseBatchHistory(
  value: unknown,
  terms: PaymentSessionTerms,
  parse: (raw: unknown, terms: unknown) => BatchRecord,
): BatchGeneration[] {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > BATCH_RENEWAL_STATE.maxHistory
  )
    return sessionFail();
  const channels = new Set<string>();
  let expiresAt = -1;
  return value.map((raw: unknown) => {
    if (
      !raw ||
      typeof raw !== 'object' ||
      !('version' in raw) ||
      (raw.version !== PAYMENT_SESSION.version &&
        raw.version !== BATCH_BLOCK_STATE.version) ||
      !('terms' in raw)
    )
      return sessionFail();
    const retired = 'retired' in raw;
    if (retired && raw.retired !== true) return sessionFail();
    const entry: BatchGeneration = {
      ...parse(
        Object.fromEntries(
          Object.entries(raw).filter(([key]) => key !== 'retired'),
        ),
        raw.terms,
      ),
      version: raw.version,
      ...(retired && { retired: true as const }),
    };
    if (
      'archive' in raw ||
      ((entry.state !== SESSION_STATES.CLOSED || !entry.settlement) &&
        !batchOpeningAbsent(entry) &&
        !entry.retired) ||
      (entry.retired && !recoverableRetiredGeneration(entry)) ||
      !entry.channelId ||
      channels.has(entry.channelId) ||
      entry.terms.expiresAt <= expiresAt ||
      entry.terms.expiresAt >= terms.expiresAt ||
      !(
        sameBatchParties(entry.terms, terms) ||
        ((entry.settlement || batchOpeningAbsent(entry) || entry.retired) &&
          compatibleBuyerGeneration(entry.terms, terms))
      )
    )
      return sessionFail(SESSION_CODES.BINDING);
    expiresAt = entry.terms.expiresAt;
    channels.add(entry.channelId);
    return entry;
  });
}
