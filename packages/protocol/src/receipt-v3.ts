import { canonicalJson } from './canonical';
import {
  CONTROL_CODES,
  CONTROL_METERING_MODES,
  OFFER_PRICING_KINDS,
  RECEIPT,
  RECEIPT_OUTCOMES,
} from './constants';
import {
  controlArray,
  controlAtomic,
  controlFail,
  controlObject,
} from './control-validation';
import { paidReceiptSignatures } from './paid-receipt-signatures';
import { settlementShares } from './payment-binding';
import { parseBuyerReceipt, parseSellerReceiptFields } from './receipt-parser';
import type { SignedReceipt } from './receipt-types';
import { parseReceiptPaymentChannel } from './receipt-v2-parser';
import type {
  BuyerReceiptV2,
  ReceiptPaymentChannel,
  SellerReceiptV2,
} from './receipt-v2-types';
import { RECEIPT_V3 } from './receipt-v3/constants';

export { RECEIPT_V3 } from './receipt-v3/constants';
export interface SplitReceiptChannel extends ReceiptPaymentChannel {
  gaps: [string, string][];
}
export interface SellerReceiptV3 extends Omit<
  SellerReceiptV2,
  'channel' | 'version'
> {
  version: typeof RECEIPT_V3.version;
  channel: SplitReceiptChannel;
}
export interface BuyerReceiptV3 extends Omit<BuyerReceiptV2, 'version'> {
  version: typeof RECEIPT_V3.version;
}
export interface ReceiptV3 {
  seller: SignedReceipt<SellerReceiptV3>;
  buyer?: SignedReceipt<BuyerReceiptV3>;
}

function versioned(value: unknown) {
  if (!value || typeof value !== 'object') return controlFail();
  const input = controlObject(value, Object.keys(value));
  if (input.version !== RECEIPT_V3.version)
    return controlFail(CONTROL_CODES.VERSION);
  return input;
}

export function parseSplitReceiptChannel(value: unknown): SplitReceiptChannel {
  const { gaps, ...fields } = controlObject(value, [
    'channelId',
    'payer',
    'baseAtomic',
    'cumulativeAtomic',
    'protocolFeeBps',
    'gaps',
  ]);
  const channel = parseReceiptPaymentChannel(fields);
  const list = controlArray(gaps, RECEIPT_V3.maxGaps);
  if (!list.length) return controlFail(CONTROL_CODES.POLICY);
  let previous = BigInt(channel.baseAtomic);
  const end = BigInt(channel.cumulativeAtomic);
  const parsed: SplitReceiptChannel['gaps'] = [];
  for (const pair of list) {
    const [from, to] = controlArray(pair, 2).map(controlAtomic);
    if (!from || !to) return controlFail();
    if (
      BigInt(from) <= previous ||
      BigInt(to) <= BigInt(from) ||
      BigInt(to) > end
    )
      return controlFail(CONTROL_CODES.POLICY);
    parsed.push([from, to]);
    previous = BigInt(to);
  }
  return { ...channel, gaps: parsed };
}

export function receiptIntervals(
  channel: ReceiptPaymentChannel | SplitReceiptChannel,
) {
  let baseAtomic = channel.baseAtomic;
  const intervals: Pick<
    ReceiptPaymentChannel,
    'baseAtomic' | 'cumulativeAtomic'
  >[] = [];
  if ('gaps' in channel) {
    for (const [cumulativeAtomic, next] of channel.gaps) {
      intervals.push({ baseAtomic, cumulativeAtomic });
      baseAtomic = next;
    }
  }
  if (baseAtomic !== channel.cumulativeAtomic)
    intervals.push({ baseAtomic, cumulativeAtomic: channel.cumulativeAtomic });
  return intervals;
}

export function splitReceiptAmounts(channel: SplitReceiptChannel) {
  const fee = (n: string) =>
    BigInt(settlementShares(n, channel.protocolFeeBps).feeAtomic);
  let amount = 0n;
  let share = 0n;
  for (const { baseAtomic, cumulativeAtomic } of receiptIntervals(channel)) {
    amount += BigInt(cumulativeAtomic) - BigInt(baseAtomic);
    share += fee(cumulativeAtomic) - fee(baseAtomic);
  }
  return { amountAtomic: String(amount), feeAtomic: String(share) };
}

export function parseSellerReceiptV3(value: unknown): SellerReceiptV3 {
  const { channel, ...fields } = versioned(value);
  const base = parseSellerReceiptFields(
    { ...fields, version: RECEIPT.version },
    true,
  );
  const pricing = base.pricing;
  if (
    pricing.kind !== OFFER_PRICING_KINDS.PAID ||
    base.metering !== CONTROL_METERING_MODES.RECOUNTED ||
    base.outcome !== RECEIPT_OUTCOMES.COMPLETED ||
    !base.streaming ||
    (pricing.prices.inputAtomicPerMtok === '0' &&
      pricing.prices.outputAtomicPerMtok === '0')
  )
    return controlFail(CONTROL_CODES.POLICY);
  const record: SellerReceiptV3 = {
    ...base,
    pricing,
    version: RECEIPT_V3.version,
    channel: parseSplitReceiptChannel(channel),
  };
  if (
    new TextEncoder().encode(canonicalJson(record)).byteLength >
    RECEIPT_V3.sellerRecordBytes
  )
    return controlFail(CONTROL_CODES.LIMIT);
  const amounts = splitReceiptAmounts(record.channel);
  if (
    amounts.amountAtomic !== record.amountAtomic ||
    amounts.feeAtomic !== record.feeAtomic
  )
    return controlFail(CONTROL_CODES.POLICY);
  return record;
}

export function parseBuyerReceiptV3(value: unknown): BuyerReceiptV3 {
  const base = parseBuyerReceipt({
    ...versioned(value),
    version: RECEIPT.version,
  });
  return { ...base, version: RECEIPT_V3.version };
}

export const {
  digest: sellerReceiptDigestV3,
  signSeller: signSellerReceiptV3,
  signBuyer: signBuyerReceiptV3,
  verify: verifyReceiptV3,
} = paidReceiptSignatures(
  RECEIPT_V3,
  parseSellerReceiptV3,
  parseBuyerReceiptV3,
);
