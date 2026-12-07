// Validates independently supplied paid-usage authorization; it never asserts chain settlement or custody.
import { canonicalJson } from '@gyblos/protocol';
import {
  CONTROL_CODES,
  CONTROL_METERING_MODES,
  OFFER_PRICING_KINDS,
  PAYMENT_BINDING,
  RECEIPT_OUTCOMES,
} from '@gyblos/protocol/constants';
import {
  controlAddress,
  controlAtomic,
  controlFail,
  controlInteger,
  controlNetwork,
  controlObject,
} from '@gyblos/protocol/control-validation';
import { parseTokenPricesV2 } from '@gyblos/protocol/pricing-v2';
import type { SellerReceiptV1 } from '@gyblos/protocol/receipt';
import type { ReceiptPaymentChannel } from '@gyblos/protocol/receipt-v2';

import { chargeV2 } from './pricing-v2';
import type { PaidReceiptPayment } from './receipts-types';

function paymentChannel(value: unknown): ReceiptPaymentChannel {
  const input = controlObject(value, [
    'channelId',
    'payer',
    'baseAtomic',
    'cumulativeAtomic',
    'protocolFeeBps',
  ]);
  return {
    channelId: controlAddress(input.channelId),
    payer: controlAddress(input.payer),
    baseAtomic: controlAtomic(input.baseAtomic),
    cumulativeAtomic: controlAtomic(input.cumulativeAtomic),
    protocolFeeBps: controlInteger(
      input.protocolFeeBps,
      0,
      PAYMENT_BINDING.maxFeeBps,
    ),
  };
}
export function receiptPayment(value: unknown): PaidReceiptPayment {
  const input = controlObject(value, [
    'pricing',
    'amountAtomic',
    'feeAtomic',
    'channel',
  ]);
  const pricing = controlObject(input.pricing, [
    'kind',
    'prices',
    'network',
    'asset',
  ]);
  if (pricing.kind !== OFFER_PRICING_KINDS.PAID)
    return controlFail(CONTROL_CODES.POLICY);
  const result: PaidReceiptPayment = {
    pricing: {
      kind: OFFER_PRICING_KINDS.PAID,
      prices: parseTokenPricesV2(pricing.prices),
      network: controlNetwork(pricing.network),
      asset: controlAddress(pricing.asset),
    },
    amountAtomic: controlAtomic(input.amountAtomic),
    feeAtomic: controlAtomic(input.feeAtomic),
    channel: paymentChannel(input.channel),
  };
  if (BigInt(result.feeAtomic) > BigInt(result.amountAtomic))
    return controlFail();
  return result;
}

export function matchPaidReceipt(
  record: Omit<SellerReceiptV1, 'version'> & {
    channel: ReceiptPaymentChannel;
  },
  payment: PaidReceiptPayment,
): void {
  if (
    record.pricing.kind !== OFFER_PRICING_KINDS.PAID ||
    record.outcome !== RECEIPT_OUTCOMES.COMPLETED ||
    (record.metering !== CONTROL_METERING_MODES.RECOUNTED &&
      record.metering !== CONTROL_METERING_MODES.DECLARED) ||
    canonicalJson(record.pricing) !== canonicalJson(payment.pricing) ||
    canonicalJson(record.channel) !== canonicalJson(payment.channel) ||
    record.amountAtomic !== payment.amountAtomic ||
    record.feeAtomic !== payment.feeAtomic
  )
    return controlFail(CONTROL_CODES.POLICY);
  const charge = record.usage.outputTokens
    ? String(
        chargeV2(
          {
            input: record.usage.inputTokens,
            output: record.usage.outputTokens,
          },
          payment.pricing.prices,
        ),
      )
    : '0';
  // A declared bill is capped at the request's maxAtomic, which the record does not carry: its amount may be
  // anything up to the price of its usage, never above. A recounted bill is exactly that price.
  const declared = record.metering === CONTROL_METERING_MODES.DECLARED;
  if (
    declared
      ? BigInt(record.amountAtomic) > BigInt(charge)
      : record.amountAtomic !== charge
  )
    return controlFail(CONTROL_CODES.POLICY);
}
