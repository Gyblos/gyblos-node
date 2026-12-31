// Projects verified terminal block usage into private attestations; approval is not chain settlement.
import {
  receiptTextSizes,
  type PaidReceiptPayment,
} from '@gyblos/core/receipts';
import type { BatchExecutionRequest } from '@gyblos/protocol/batch-channel';
import {
  OFFER_PRICING_KINDS,
  RECEIPT_CHANNEL_CODES,
  RECEIPT_OUTCOMES,
} from '@gyblos/protocol/constants';
import type { ExecutionResult } from '@gyblos/protocol/free-execution';
import { settlementShares } from '@gyblos/protocol/payment-binding';
import type {
  PaymentSessionTerms,
  SessionBill,
} from '@gyblos/protocol/payment-session';
import { cacheUsageEnabled } from '@gyblos/protocol/pricing-v2';
import { ReceiptChannelError } from '@gyblos/protocol/receipt-channel';
import { splitReceiptAmounts } from '@gyblos/protocol/receipt-v3';
import { conversationText, recordedFinishReason } from '@gyblos/protocol/tools';

import type { BuyerBatchSessionOptions } from './batch-buyer-types';
import type { ReceiptIntervals } from './batch-receipt-intervals';
import type { PaidBuyerReceiptEvidence } from './receipt-buyer';
import type { PaidSellerReceiptOptions } from './receipt-seller';

function shareIncrement(
  bill: SessionBill,
  base: string,
  protocolFeeBps: number,
  share: keyof ReturnType<typeof settlementShares>,
) {
  const before = settlementShares(base, protocolFeeBps);
  const after = settlementShares(bill.cumulativeAtomic, protocolFeeBps);
  return BigInt(after[share]) - BigInt(before[share]);
}
export function billRevenue(
  bill: SessionBill,
  protocolFeeBps: number,
  previous?: SessionBill,
) {
  const amount =
    BigInt(bill.chargedAtomic) - BigInt(previous?.chargedAtomic ?? '0');
  const base = String(BigInt(bill.cumulativeAtomic) - amount);
  return shareIncrement(bill, base, protocolFeeBps, 'sellerAtomic');
}
export function sessionReceiptPayment(
  request: BatchExecutionRequest,
  terms: PaymentSessionTerms,
  start: string | ReceiptIntervals | undefined,
  bill: SessionBill,
): PaidReceiptPayment {
  if (start === undefined || bill.requestId !== request.requestId)
    throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.BINDING);
  const { baseAtomic, gaps } =
    typeof start === 'string'
      ? { baseAtomic: start, gaps: [] }
      : start.finish(bill);
  const channel = {
    channelId: request.channelId,
    payer: terms.buyer,
    baseAtomic,
    cumulativeAtomic: bill.cumulativeAtomic,
    protocolFeeBps: terms.protocolFeeBps,
  };
  const amounts = gaps.length
    ? splitReceiptAmounts({ ...channel, gaps })
    : {
        amountAtomic: String(
          BigInt(bill.cumulativeAtomic) - BigInt(baseAtomic),
        ),
        feeAtomic: String(
          shareIncrement(bill, baseAtomic, terms.protocolFeeBps, 'feeAtomic'),
        ),
      };
  if (amounts.amountAtomic !== bill.chargedAtomic)
    throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.BINDING);
  return {
    pricing: {
      kind: OFFER_PRICING_KINDS.PAID,
      prices: request.quote.offer.prices,
      network: terms.network,
      asset: terms.mint,
    },
    ...amounts,
    channel: gaps.length ? { ...channel, gaps } : channel,
  };
}
function sessionReceiptEvidence(
  request: BatchExecutionRequest,
  requestDigest: string,
  result: ExecutionResult,
  payment: PaidReceiptPayment,
  first: number | null,
  total: number,
): PaidBuyerReceiptEvidence {
  const offer = request.quote.offer;
  return {
    metering: offer.meteringMode,
    ...(cacheUsageEnabled(offer) &&
      result.usage.cachedInputTokens !== undefined && {
        cachedInputTokens: result.usage.cachedInputTokens,
      }),
    context: {
      requestId: request.requestId,
      requestDigest,
      sellerNodeId: offer.nodeId,
      buyerNodeId: offer.buyerNodeId,
      owner: offer.owner,
      selection: offer.selection,
      reasoning: offer.reasoning,
      streaming: true,
    },
    observed: {
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      outputBytes: Buffer.byteLength(result.text),
      firstTokenMs: result.text ? (first ?? total) : null,
      totalMs: total,
    },
    payment,
  };
}
export function publishSessionReceipt(
  options: PaidSellerReceiptOptions,
  request: BatchExecutionRequest,
  requestDigest: string,
  result: ExecutionResult,
  payment: PaidReceiptPayment,
  receivedAt: number,
  first: number | null,
  total: number,
) {
  const evidence = sessionReceiptEvidence(
    request,
    requestDigest,
    result,
    payment,
    first,
    total,
  );
  options.publisher.publish({
    record: {
      ...evidence.context,
      engineKind: options.engineKind,
      metering: evidence.metering,
      usage: {
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        ...(evidence.cachedInputTokens !== undefined && {
          cachedInputTokens: evidence.cachedInputTokens,
        }),
        reasoningTokens: result.usage.reasoningTokens ?? null,
      },
      sizes: receiptTextSizes(
        conversationText(request.input.messages),
        result.text,
      ),
      timing: {
        receivedAt,
        firstTokenMs: evidence.observed.firstTokenMs,
        totalMs: total,
      },
      outcome: RECEIPT_OUTCOMES.COMPLETED,
      code: null,
      reason: null,
      finishReason: recordedFinishReason(result.finishReason),
    },
    payment,
  });
}

// Hands the buyer's evidence of one completed paid request to its receipt worker. Receipt work never
// changes execution or the durable financial result; a failure is counted by the worker's health.
export function publishBuyerSessionReceipt(
  receipt: BuyerBatchSessionOptions<never>['receipt'],
  request: BatchExecutionRequest,
  requestDigest: string,
  result: ExecutionResult,
  payment: () => PaidReceiptPayment,
  first: number | null,
  total: number,
) {
  if (!receipt) return;
  try {
    const evidence = sessionReceiptEvidence(
      request,
      requestDigest,
      result,
      payment(),
      first,
      total,
    );
    void Promise.resolve(receipt(evidence, request.quote)).catch(() => {});
  } catch {
    /* Receipt work never changes execution or the durable financial result. */
  }
}
