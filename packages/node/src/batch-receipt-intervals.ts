import { RECEIPT_CHANNEL_CODES } from '@gyblos/protocol/constants';
import type {
  SessionBill,
  SessionRequest,
} from '@gyblos/protocol/payment-session';
import { ReceiptChannelError } from '@gyblos/protocol/receipt-channel';
import {
  RECEIPT_V3,
  type SplitReceiptChannel,
} from '@gyblos/protocol/receipt-v3';
import type { SessionBlockIntent } from '@gyblos/protocol/session-blocks';

export function receiptIntervalsFor(pending: SessionRequest) {
  const gaps: SplitReceiptChannel['gaps'] = [];
  let baseAtomic: string | undefined;
  let previousEnd: string | undefined;
  let charge = 0n;
  let sequence = 0;
  let digest: string | undefined;
  let terminal = false;
  let incomplete = false;
  function matches(bill: SessionBill) {
    return (
      bill.requestId === pending.requestId &&
      bill.requestDigest === pending.requestDigest &&
      bill.maxAtomic === pending.maxAtomic
    );
  }
  function record(intent: SessionBlockIntent) {
    const { bill, index } = intent;
    if (index + 1 === sequence && digest === intent.digest) return;
    if (index !== sequence || !matches(bill) || terminal) return false;
    const charged = BigInt(bill.chargedAtomic);
    const amount = charged - charge;
    const start = BigInt(bill.cumulativeAtomic) - amount;
    if (amount < 0n || start < BigInt(previousEnd ?? '0')) return false;
    if (amount > 0n || intent.terminal) {
      baseAtomic ??= String(start);
      if (previousEnd !== undefined && previousEnd !== String(start)) {
        if (gaps.length >= RECEIPT_V3.maxGaps) return false;
        gaps.push([previousEnd, String(start)]);
      }
      previousEnd = bill.cumulativeAtomic;
    }
    charge = charged;
    terminal = intent.terminal;
    digest = intent.digest;
    sequence++;
    return true;
  }
  return {
    accept(intent: SessionBlockIntent) {
      if (incomplete) return;
      try {
        if (record(intent) === false) incomplete = true;
      } catch {
        incomplete = true;
      }
    },
    finish(bill: SessionBill) {
      if (
        incomplete ||
        baseAtomic === undefined ||
        !terminal ||
        !matches(bill) ||
        bill.chargedAtomic !== String(charge) ||
        bill.cumulativeAtomic !== previousEnd
      )
        throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.BINDING);
      return { baseAtomic, gaps };
    },
  };
}

export type ReceiptIntervals = ReturnType<typeof receiptIntervalsFor>;
