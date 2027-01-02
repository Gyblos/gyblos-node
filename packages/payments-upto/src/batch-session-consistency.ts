// Cross-checks durable financial totals and bindings; does not replace SDK signatures or chain evidence.
import { canonicalJson } from '@gyblos/protocol';
import { SESSION_STATES, sessionFail } from '@gyblos/protocol/payment-session';

import { blockCharge, coherentBlocks } from './batch-block-state';
import { batchOpeningAbsent } from './batch-opening-proof';
import { confirmedDeposit } from './batch-session-deposit';
import type { BatchRecord } from './batch-session-types';

function closesAtLeast({ closing, voucher }: BatchRecord) {
  if (closing?.type !== 'refund' && closing?.type !== 'seal') return false;
  if (!closing.voucher || !voucher) return false;
  return (
    canonicalJson(closing.voucher) === canonicalJson(voucher) ||
    (closing.voucher.channelId === voucher.channelId &&
      BigInt(closing.voucher.maxClaimableAmount) >
        BigInt(voucher.maxClaimableAmount))
  );
}

export function coherentRecord(record: BatchRecord) {
  batchOpeningAbsent(record);
  const cumulative = BigInt(record.cumulativeAtomic);
  const accepted = Object.values(record.requests).filter(
    (request) => request.accepted && !record.blocks?.[request.requestId],
  );
  const pending = Object.values(record.requests).filter(
    (request) =>
      !request.accepted &&
      request.bill !== null &&
      !record.blocks?.[request.requestId],
  );
  for (const request of Object.values(record.requests)) {
    if (request.accepted && request.bill === null) sessionFail();
    if (
      request.bill &&
      (request.bill.requestId !== request.requestId ||
        request.bill.requestDigest !== request.requestDigest ||
        request.bill.maxAtomic !== request.maxAtomic)
    )
      sessionFail();
  }
  const committed = accepted.reduce(
    (sum, request) => sum + BigInt(request.bill!.chargedAtomic),
    coherentBlocks(record) + BigInt(record.folded?.atomic ?? '0'),
  );
  checkWindow(record, pending.length, committed);
  const signed =
    committed +
    pending.reduce(
      (sum, request) => sum + BigInt(request.bill!.chargedAtomic),
      0n,
    );
  if (cumulative !== committed && cumulative !== signed) sessionFail();
  if (record.opening && record.opening.voucher?.channelId !== record.channelId)
    sessionFail();
  if (
    record.voucher &&
    (record.voucher.channelId !== record.channelId ||
      record.voucher.maxClaimableAmount !== record.cumulativeAtomic)
  )
    sessionFail();
  if (
    record.state !== SESSION_STATES.OPENING &&
    (!record.opening || !record.voucher)
  )
    sessionFail();
  if (
    record.closing &&
    (record.closing.type === 'refund' || record.closing.type === 'seal') &&
    (canonicalJson(record.closing.channelConfig) !==
      canonicalJson(record.opening?.channelConfig) ||
      !closesAtLeast(record))
  )
    sessionFail();
  if (record.state === SESSION_STATES.CLOSED && !record.settlement)
    sessionFail();
  if (
    record.settlement &&
    (record.settlement.channelId !== record.channelId ||
      (record.settlement.refundedAtomic !== null &&
        BigInt(record.settlement.refundedAtomic) +
          BigInt(record.settlement.chargedAtomic) <
          BigInt(confirmedDeposit(record))))
  )
    sessionFail();
}

function checkWindow(
  record: BatchRecord,
  pendingCount: number,
  committed: bigint,
) {
  if (!record.maxInFlight) return;
  const holds = Object.values(record.requests).filter((row) => !row.accepted);
  if (pendingCount > 1 || holds.length > record.maxInFlight) sessionFail();
  const exposure = holds.reduce((total, row) => {
    const block = record.blocks?.[row.requestId];
    return total + BigInt(row.maxAtomic) - (block ? blockCharge(block) : 0n);
  }, committed);
  if (exposure > BigInt(confirmedDeposit(record))) sessionFail();
}
