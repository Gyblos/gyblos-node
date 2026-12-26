import { PROTOCOL_FEE } from '@gyblos/config/network';
import { chargeV2 } from '@gyblos/core/pricing-v2';
import { SESSION_VERDICTS } from '@gyblos/node/constants';
import { sessionApproval } from '@gyblos/node/session-accounting';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  ENGINE_DONE_REASONS,
  OFFER_PRICING_KINDS,
  PAYMENT_BINDING,
  PUBLIC_RECORD_LIMITS,
  V2_PRICING,
} from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import {
  controlAtomic,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import { grossAtomicPerMtok } from '@gyblos/protocol/payment-binding';
import { TOOL_CALLS_DONE } from '@gyblos/protocol/tools';

import { ERRORS } from './constants';
import { record } from './contract';
import { MANAGED_FEE_BPS } from './managed-constants';
import { usage, type Counts } from './usage';

export interface ManagedPrice extends TokenPricesV2 {
  maxInputTokens: number;
  maxOutputTokens: number;
}

const basis = BigInt(PAYMENT_BINDING.bpsDenominator);
const sellerShare = basis - BigInt(MANAGED_FEE_BPS);
const million = BigInt(V2_PRICING.tokensPerUnit);

function validate(price: ManagedPrice) {
  controlInteger(
    price.maxInputTokens,
    1,
    PUBLIC_RECORD_LIMITS.maxContextTokens,
  );
  controlInteger(
    price.maxOutputTokens,
    1,
    PUBLIC_RECORD_LIMITS.maxContextTokens,
  );
  const input = controlAtomic(price.inputAtomicPerMtok);
  const output = controlAtomic(price.outputAtomicPerMtok);
  if (input === '0' && output === '0') throw Error(ERRORS.CONFIG);
}

function bounded(price: ManagedPrice, counts: Counts) {
  return {
    input: controlInteger(counts.input, 0, price.maxInputTokens),
    output: controlInteger(counts.output, 0, price.maxOutputTokens),
  };
}

function retail(weighted: bigint, unit = 1n) {
  const divisor = unit * sellerShare;
  return controlInteger(Number((weighted * basis + divisor - 1n) / divisor));
}

export function priceFor(price: ManagedPrice, counts: Counts): number {
  validate(price);
  const { input, output } = bounded(price, counts);
  return retail(
    BigInt(input) * BigInt(price.inputAtomicPerMtok) +
      BigInt(output) * BigInt(price.outputAtomicPerMtok),
    million,
  );
}

export function ratesFor(price: ManagedPrice) {
  const maxChargeMicros = priceFor(price, {
    input: price.maxInputTokens,
    output: price.maxOutputTokens,
  });
  return {
    inputMicrosPerMillion: retail(BigInt(price.inputAtomicPerMtok)),
    outputMicrosPerMillion: retail(BigInt(price.outputAtomicPerMtok)),
    maxChargeMicros,
  };
}

export function grossPrices(price: ManagedPrice): TokenPricesV2 {
  validate(price);
  const gross = (value: string) =>
    controlAtomic(grossAtomicPerMtok(value, PROTOCOL_FEE.bps));
  return {
    inputAtomicPerMtok: gross(price.inputAtomicPerMtok),
    outputAtomicPerMtok: gross(price.outputAtomicPerMtok),
  };
}

export function channelCost(price: ManagedPrice, counts: Counts): bigint {
  const gross = grossPrices(price);
  const tokens = bounded(price, counts);
  return tokens.output === 0 ? 0n : chargeV2(tokens, gross);
}

function terminal(frame: Record<string, unknown>, maximumOutput: number) {
  const tokens = usage(frame);
  const choices = frame.choices;
  const choice: unknown =
    Array.isArray(choices) && choices.length === 1 ? choices[0] : null;
  if (
    frame[BUYER_API.EXECUTION_FIELD] !== OFFER_PRICING_KINDS.PAID ||
    frame[BUYER_API.UNCHARGED_FIELD] !== undefined ||
    frame[BUYER_API.NEVER_SENT_FIELD] !== undefined ||
    frame.error !== undefined ||
    !record(choice) ||
    (choice.finish_reason !== ENGINE_DONE_REASONS.STOP &&
      choice.finish_reason !== ENGINE_DONE_REASONS.LENGTH &&
      choice.finish_reason !== TOOL_CALLS_DONE) ||
    !tokens ||
    tokens.input === 0 ||
    tokens.output > maximumOutput ||
    !record(frame.usage) ||
    frame.usage.total_tokens !== tokens.input + tokens.output
  )
    throw Error(ERRORS.UPSTREAM);
  if (frame.usage.completion_tokens_details !== undefined) {
    const details = controlObject(frame.usage.completion_tokens_details, [
      'reasoning_tokens',
    ]);
    controlInteger(details.reasoning_tokens, 0, tokens.output);
  }
  return tokens;
}

function approval(value: unknown, amount: bigint) {
  const payment = controlObject(value, [
    'verdict',
    'expectedAtomic',
    'maxAtomic',
    'recorded',
    'chargedAtomic',
    'refundedAtomic',
    'sellerAtomic',
    'feeAtomic',
    'session',
  ]);
  const session = sessionApproval(payment.session);
  const { approvedAtomic, cumulativeAtomic, depositAtomic } = session;
  const maximum = BigInt(controlAtomic(payment.maxAtomic));
  if (
    payment.verdict !== SESSION_VERDICTS.APPROVED ||
    payment.recorded !== true ||
    payment.chargedAtomic !== null ||
    payment.refundedAtomic !== null ||
    payment.feeAtomic !== null ||
    payment.sellerAtomic !== null ||
    payment.expectedAtomic !== approvedAtomic ||
    BigInt(approvedAtomic) !== amount ||
    amount > maximum ||
    BigInt(cumulativeAtomic) - amount + maximum > BigInt(depositAtomic) ||
    (session.continuation &&
      session.continuation.depositAtomic !== depositAtomic)
  )
    throw Error(ERRORS.UPSTREAM);
  return { approvedAtomic, cumulativeAtomic, depositAtomic };
}

export function approvalFor(
  frame: Record<string, unknown>,
  price: ManagedPrice,
  maximumOutput: number,
) {
  controlInteger(maximumOutput, 1, price.maxOutputTokens);
  const tokens = terminal(frame, maximumOutput);
  const evidence = approval(
    frame[BUYER_API.PAYMENT_FIELD],
    channelCost(price, tokens),
  );
  return {
    ...tokens,
    costMicros: tokens.output === 0 ? 0 : priceFor(price, tokens),
    ...evidence,
  };
}
