// Parse free, settled and channel-approved responses from the authenticated buyer.
import { SESSION_VERDICTS } from '@gyblos/node/constants';
import { sessionApproval } from '@gyblos/node/session-accounting';
import {
  BUYER_API,
  buyerAtomic,
  type BuyerApiPolicy,
} from '@gyblos/protocol/buyer-api';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
  OFFER_PRICING_KINDS,
} from '@gyblos/protocol/constants';

import { RESPONSE_COST_KIND, RESPONSE_COST_UNIT } from './constants';
import { usdcMint } from './network/model';
import { observedResponse, reportedUsage } from './response-metrics';
import type { X402Budget } from './x402-budget';
import type { DesktopSellerChoice } from './x402-http';
import { DESKTOP_X402, x402Amount } from './x402-model';
import { channelContinued } from './x402-replacement';

export function buyerResponseObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid buyer response');
  return value as Record<string, unknown>;
}
export function parseBuyerReply(input: unknown, policy: BuyerApiPolicy) {
  const value = buyerResponseObject(input);
  if (
    value.model !== policy.model ||
    !Array.isArray(value.choices) ||
    value.choices.length !== 1
  )
    throw new Error('Invalid buyer response');
  const choice = buyerResponseObject(value.choices[0]);
  const message = buyerResponseObject(choice.message);
  if (
    message.role !== FREE_CHAT_ROLES.ASSISTANT ||
    typeof message.content !== 'string' ||
    message.content.length > DESKTOP_X402.MAX_RESPONSE ||
    (choice.finish_reason !== ENGINE_DONE_REASONS.STOP &&
      choice.finish_reason !== ENGINE_DONE_REASONS.LENGTH)
  )
    throw new Error('Incomplete buyer response');
  const payment = value[BUYER_API.PAYMENT_FIELD];
  const usage = reportedUsage(value.usage, policy.maxTokens);
  if (
    value[BUYER_API.EXECUTION_FIELD] === OFFER_PRICING_KINDS.FREE &&
    payment === undefined
  )
    return {
      text: message.content,
      chargeAtomic: '0',
      transaction: null,
      free: true,
      usage,
    };
  const paid = buyerResponseObject(payment);
  if (paid.verdict === SESSION_VERDICTS.APPROVED) {
    const approval = approvedSession(paid, policy, value);
    return {
      text: message.content,
      chargeAtomic: approval.approvedAtomic,
      transaction: null,
      free: false,
      usage,
      sessionApproval: approval,
    };
  }
  throw new Error(
    'Payment is not confirmed. Further messages are blocked until review.',
  );
}

function approvedSession(
  paid: Record<string, unknown>,
  policy: BuyerApiPolicy,
  value: Record<string, unknown>,
) {
  if (
    !paid.session ||
    paid.recorded !== true ||
    paid.chargedAtomic !== null ||
    paid.refundedAtomic !== null ||
    paid.feeAtomic !== null ||
    paid.sellerAtomic !== null ||
    paid.transaction !== undefined ||
    !buyerAtomic(paid.maxAtomic) ||
    BigInt(paid.maxAtomic) > BigInt(policy.maxAtomic) ||
    value[BUYER_API.EXECUTION_FIELD] !== OFFER_PRICING_KINDS.PAID
  )
    throw new Error('Payment is not confirmed.');
  const approval = sessionApproval(paid.session);
  if (
    approval.approvedAtomic !== paid.expectedAtomic ||
    BigInt(approval.approvedAtomic) > BigInt(paid.maxAtomic)
  )
    throw new Error('Invalid channel approval');
  return approval;
}

export function buyerReplyMetrics(
  reply: ReturnType<typeof parseBuyerReply>,
  policy: BuyerApiPolicy,
  responseMs: number,
) {
  return observedResponse(
    responseMs,
    {
      amount: x402Amount(reply.chargeAtomic, policy),
      unit: usdcMint(policy.mint)
        ? RESPONSE_COST_UNIT.USDC
        : RESPONSE_COST_UNIT.ATOMIC,
      kind: reply.sessionApproval
        ? RESPONSE_COST_KIND.RECORDED
        : RESPONSE_COST_KIND.SETTLED,
    },
    reply.usage,
  );
}

export async function finishChat(
  budget: X402Budget,
  id: string,
  policy: BuyerApiPolicy,
  body: unknown,
  choice: DesktopSellerChoice | undefined,
  signal: AbortSignal,
  responseMs: number,
) {
  const reply = parseBuyerReply(body, policy);
  if (choice === OFFER_PRICING_KINDS.FREE && !reply.free)
    throw new Error('The seller did not return a free response.');
  if (
    choice &&
    choice !== OFFER_PRICING_KINDS.FREE &&
    !reply.free &&
    !reply.sessionApproval
  )
    throw new Error('Missing channel approval');
  const summary =
    choice === OFFER_PRICING_KINDS.FREE
      ? await budget.recordFree(id, policy)
      : await budget.complete(
          id,
          reply,
          typeof choice === 'object' ? choice.modelId : undefined,
        );
  signal.throwIfAborted();
  const metrics = buyerReplyMetrics(reply, policy, responseMs);
  return {
    text: reply.text,
    model: policy.model,
    summary,
    metrics,
    ...channelContinued(reply.sessionApproval),
  };
}
