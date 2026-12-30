import { MAINNET, MAINNET_USDC, PROTOCOL_FEE } from '@gyblos/config/network';
import { settlementShares } from '@gyblos/protocol/payment-binding';
import {
  sellerReceiptDigestV2,
  signBuyerReceiptV2,
  signSellerReceiptV2,
} from '@gyblos/protocol/receipt-v2';
import {
  RECEIPT_V3,
  sellerReceiptDigestV3,
  signBuyerReceiptV3,
  signSellerReceiptV3,
  splitReceiptAmounts,
  type SplitReceiptChannel,
} from '@gyblos/protocol/receipt-v3';

import { day } from './analytics-market';
import { paidBuyerRecord, type paidReceiptFixture } from './receipt-v2';

export function signedReceipts(
  f: ReturnType<typeof paidReceiptFixture>,
  through: number,
) {
  const pair = async (
    index: number,
    base = index * 70,
    started = index * 100,
    disagree = false,
    cache?: { tokens: number; rate?: string; amount: number },
  ) => {
    const amount = cache?.amount ?? 70;
    const fee = (amount: number) =>
      BigInt(settlementShares(String(amount), PROTOCOL_FEE.bps).feeAtomic);
    const record = {
      ...f.record,
      requestId: (index + 1).toString(16).padStart(32, '0'),
      pricing: {
        ...f.record.pricing,
        network: MAINNET,
        asset: MAINNET_USDC,
        prices: {
          ...f.record.pricing.prices,
          ...(cache?.rate !== undefined && {
            cachedInputAtomicPerMtok: cache.rate,
          }),
        },
      },
      usage: {
        ...f.record.usage,
        ...(cache && { cachedInputTokens: cache.tokens }),
      },
      amountAtomic: String(amount),
      timing: { ...f.record.timing, receivedAt: through - day + started },
      channel: {
        ...f.record.channel,
        baseAtomic: String(base),
        cumulativeAtomic: String(base + amount),
      },
      feeAtomic: String(fee(base + amount) - fee(base)),
    };
    const buyer = paidBuyerRecord(record, await sellerReceiptDigestV2(record));
    if (disagree) buyer.observed.outputTokens = 9;
    return {
      seller: await signSellerReceiptV2(record, f.seller.sign),
      buyer: await signBuyerReceiptV2(buyer, f.buyer.sign),
    };
  };
  const split = async (start = 35, end = 105, started = 15) => {
    const original = await pair(0);
    const second = await pair(1, start, started);
    const channel: SplitReceiptChannel = {
      ...original.seller.record.channel,
      cumulativeAtomic: String(70 + end - start),
      gaps: [[String(start), String(end)]],
    };
    const record = {
      ...original.seller.record,
      ...splitReceiptAmounts(channel),
      channel,
      version: RECEIPT_V3.version,
    };
    const buyer = {
      ...original.buyer.record,
      version: RECEIPT_V3.version,
      sellerReceiptDigest: await sellerReceiptDigestV3(record),
    };
    const first = {
      seller: await signSellerReceiptV3(record, f.seller.sign),
      buyer: await signBuyerReceiptV3(buyer, f.buyer.sign),
    };
    return [first, second] as const;
  };
  return { pair, split };
}
