// Parses bounded private checkpoint metadata and derives signed charge without storing response content.
import { isDeepStrictEqual } from 'node:util';

import {
  controlAtomic,
  controlHex,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  PAYMENT_SESSION,
  sessionFail,
  type SessionVoucher,
} from '@gyblos/protocol/payment-session';
import {
  parseSessionBlockIntent,
  type SessionBlockIntent,
} from '@gyblos/protocol/session-blocks';

import { confirmedDeposit } from './batch-session-deposit';
import type { BatchRecord, BatchRequestBlocks } from './batch-session-types';

function effectiveBlock(
  progress: BatchRequestBlocks,
): SessionBlockIntent | null {
  return progress.pending?.voucher
    ? progress.pending.intent
    : progress.accepted;
}
export function blockCharge(progress: BatchRequestBlocks): bigint {
  return BigInt(effectiveBlock(progress)?.bill.chargedAtomic ?? '0');
}
export function settledWindowBlock(record: BatchRecord, settled: string) {
  if (!record.maxInFlight || !record.blocks) return undefined;
  const last = Object.values(record.blocks).find((row) => row.pending);
  if (!last?.pending) return undefined;
  const full = blockCharge(last);
  const charged =
    settled === record.cumulativeAtomic
      ? full
      : BigInt(last.accepted?.bill.chargedAtomic ?? '0');
  if (BigInt(record.cumulativeAtomic) - full + charged !== BigInt(settled))
    return undefined;
  return { requestId: last.pending.intent.bill.requestId, charged };
}
export function parseBlocks(
  value: unknown,
  requests: BatchRecord['requests'],
  voucher: (value: unknown) => SessionVoucher,
  previous?: BatchRecord['blocks'],
): NonNullable<BatchRecord['blocks']> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length > Object.keys(requests).length
  )
    return sessionFail();
  const blocks: NonNullable<BatchRecord['blocks']> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!Object.hasOwn(requests, key)) return sessionFail();
    const existing = previous?.[key];
    if (existing && raw === existing && Object.isFrozen(existing)) {
      blocks[key] = existing;
      continue;
    }
    controlHex(key, PAYMENT_SESSION.requestIdBytes);
    const row = controlObject(raw, [
      'baseAtomic',
      'accepted',
      'pending',
      ...(raw && typeof raw === 'object' && Object.hasOwn(raw, 'questionDigest')
        ? ['questionDigest']
        : []),
    ]);
    const pending =
      row.pending === null
        ? null
        : controlObject(row.pending, ['intent', 'voucher']);
    blocks[key] = {
      ...(row.questionDigest !== undefined && {
        questionDigest: controlHex(row.questionDigest),
      }),
      baseAtomic: controlAtomic(row.baseAtomic),
      accepted:
        row.accepted === null ? null : parseSessionBlockIntent(row.accepted),
      pending: pending
        ? {
            intent: parseSessionBlockIntent(pending.intent),
            voucher: pending.voucher === null ? null : voucher(pending.voucher),
          }
        : null,
    };
  }
  return blocks;
}
function bound(
  record: BatchRecord,
  request: BatchRecord['requests'][string],
  progress: BatchRequestBlocks,
  intent: SessionBlockIntent,
) {
  const bill = intent.bill;
  if (
    bill.requestId !== request.requestId ||
    bill.requestDigest !== request.requestDigest ||
    bill.maxAtomic !== request.maxAtomic ||
    (record.maxInFlight
      ? BigInt(bill.cumulativeAtomic) <
          BigInt(progress.baseAtomic) + BigInt(bill.chargedAtomic) ||
        (intent === progress.accepted &&
          BigInt(bill.cumulativeAtomic) > BigInt(record.cumulativeAtomic))
      : BigInt(bill.cumulativeAtomic) !==
        BigInt(progress.baseAtomic) + BigInt(bill.chargedAtomic)) ||
    BigInt(bill.cumulativeAtomic) > BigInt(confirmedDeposit(record))
  )
    return sessionFail();
}
export function coherentBlocks(record: BatchRecord): bigint {
  let signed = 0n;
  if (!record.blocks) return signed;
  if (
    record.maxInFlight
      ? Object.keys(record.blocks).length !==
          Object.keys(record.requests).length ||
        Object.values(record.blocks).filter((row) => row.pending).length > 1
      : Object.values(record.requests).filter((row) => !row.accepted).length > 1
  )
    return sessionFail();
  for (const [key, progress] of Object.entries(record.blocks)) {
    const request = record.requests[key];
    if (
      !request ||
      BigInt(progress.baseAtomic) > BigInt(confirmedDeposit(record))
    )
      return sessionFail();
    if (progress.accepted) bound(record, request, progress, progress.accepted);
    if (progress.pending) {
      const { intent, voucher } = progress.pending;
      bound(record, request, progress, intent);
      if (
        record.maxInFlight &&
        BigInt(intent.bill.cumulativeAtomic) !==
          BigInt(record.cumulativeAtomic) +
            (voucher
              ? 0n
              : BigInt(intent.bill.chargedAtomic) -
                BigInt(progress.accepted?.bill.chargedAtomic ?? '0'))
      )
        sessionFail();
      if (
        intent.index !==
          (progress.accepted ? progress.accepted.index + 1 : 0) ||
        progress.accepted?.terminal
      )
        return sessionFail();
      if (
        progress.accepted &&
        (intent.usage.inputTokens !== progress.accepted.usage.inputTokens ||
          intent.usage.outputTokens < progress.accepted.usage.outputTokens ||
          BigInt(intent.bill.chargedAtomic) <
            blockCharge({ ...progress, pending: null }))
      )
        return sessionFail();
      if (
        voucher &&
        (voucher.channelId !== record.channelId ||
          voucher.maxClaimableAmount !== intent.bill.cumulativeAtomic)
      )
        return sessionFail();
    }
    const complete =
      progress.accepted !== null &&
      (progress.accepted.terminal ||
        (!!record.maxInFlight && request.accepted)) &&
      progress.pending === null;
    if (
      request.accepted !== complete ||
      (complete
        ? !isDeepStrictEqual(request.bill, progress.accepted!.bill)
        : request.bill !== null)
    )
      return sessionFail();
    signed += blockCharge(progress);
  }
  return signed;
}
