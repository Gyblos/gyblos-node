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
export function retirableGeneration(record: BatchRecord) {
  return (
    record.state === SESSION_STATES.OPEN &&
    record.channelId !== '' &&
    record.opening !== null &&
    record.closing === null &&
    record.settlement === null &&
    Object.entries(record.pending).every(
      ([key, requestId]) =>
        key === BATCH_BUYER_CHECKPOINTS.DECLINED_REQUEST &&
        !Object.hasOwn(record.requests, requestId),
    ) &&
    Object.values(record.requests).every((request) => request.accepted) &&
    Object.values(record.blocks ?? {}).every((progress) => !progress.pending)
  );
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
      ((entry.state !== SESSION_STATES.CLOSED || !entry.settlement) &&
        !batchOpeningAbsent(entry) &&
        !entry.retired) ||
      (entry.retired && !retirableGeneration(entry)) ||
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
