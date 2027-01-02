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
  controlArray,
  controlAtomic,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import { grossAtomicPerMtok } from '@gyblos/protocol/payment-binding';
import {
  cachedInputRateV2,
  parseTokenPricesV2,
  tokenPricesV2,
} from '@gyblos/protocol/pricing-v2';
import { TOOL_CALLS_DONE } from '@gyblos/protocol/tools';

import { ERRORS, LIMITS } from './constants';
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
  const { inputAtomicPerMtok: input, outputAtomicPerMtok: output } =
    parseTokenPricesV2(tokenPricesV2(price));
  if (input === '0' && output === '0') throw Error(ERRORS.CONFIG);
}

function bounded(price: ManagedPrice, counts: Counts) {
  const input = controlInteger(counts.input, 0, price.maxInputTokens);
  return {
    input,
    ...(counts.cachedInputTokens !== undefined && {
      cachedInputTokens: controlInteger(counts.cachedInputTokens, 0, input),
    }),
    output: controlInteger(counts.output, 0, price.maxOutputTokens),
  };
}

function retail(weighted: bigint, unit = 1n) {
  const divisor = unit * sellerShare;
  return controlInteger(Number((weighted * basis + divisor - 1n) / divisor));
}

export function priceFor(price: ManagedPrice, counts: Counts): number {
  validate(price);
  const { input, output, cachedInputTokens = 0 } = bounded(price, counts);
  return retail(
    BigInt(input - cachedInputTokens) * BigInt(price.inputAtomicPerMtok) +
      BigInt(cachedInputTokens) * BigInt(cachedInputRateV2(price)) +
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
    ...(price.cachedInputAtomicPerMtok !== undefined && {
      cachedInputMicrosPerMillion: retail(
        BigInt(price.cachedInputAtomicPerMtok),
      ),
    }),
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
    ...(price.cachedInputAtomicPerMtok !== undefined && {
      cachedInputAtomicPerMtok: gross(price.cachedInputAtomicPerMtok),
    }),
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
  if (frame.usage.prompt_tokens_details !== undefined) {
    const details = controlObject(frame.usage.prompt_tokens_details, [
      'cached_tokens',
    ]);
    return {
      ...tokens,
      cachedInputTokens: controlInteger(details.cached_tokens, 0, tokens.input),
    };
  }
  return tokens;
}

interface NativeLookup {
  requestId: string;
  seller: string;
  model: string;
  prices: TokenPricesV2;
  maxAtomic: string;
}
function approval(value: unknown, amount: bigint, lookup?: NativeLookup) {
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
    (lookup &&
      (maximum === 0n ||
        maximum > BigInt(lookup.maxAtomic) ||
        (session.continuation &&
          session.continuation.sellerNodeId !== lookup.seller))) ||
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

export function nativeRelease(value: unknown, lookup: NativeLookup) {
  const frame = controlObject(value, [
    'lineId',
    'seller',
    'model',
    'prices',
    'maxAtomic',
    'error',
  ]);
  const error = controlObject(frame.error, [BUYER_API.UNCHARGED_FIELD]);
  const prices = parseTokenPricesV2(frame.prices);
  if (
    error[BUYER_API.UNCHARGED_FIELD] !== true ||
    frame.lineId !== lookup.requestId ||
    frame.seller !== lookup.seller ||
    frame.model !== lookup.model ||
    frame.maxAtomic !== lookup.maxAtomic ||
    prices.inputAtomicPerMtok !== lookup.prices.inputAtomicPerMtok ||
    prices.outputAtomicPerMtok !== lookup.prices.outputAtomicPerMtok ||
    prices.cachedInputAtomicPerMtok !== lookup.prices.cachedInputAtomicPerMtok
  )
    throw Error(ERRORS.REVIEW);
  return frame;
}

export function nativeReceipt(value: unknown, lookup: NativeLookup) {
  const frame = controlObject(value, [
    'lineId',
    'seller',
    'model',
    'choices',
    'usage',
    BUYER_API.EXECUTION_FIELD,
    BUYER_API.PAYMENT_FIELD,
  ]);
  const payment = frame[BUYER_API.PAYMENT_FIELD];
  if (
    frame.lineId !== lookup.requestId ||
    frame.seller !== lookup.seller ||
    frame.model !== lookup.model ||
    !record(frame.usage)
  )
    throw Error(ERRORS.REVIEW);
  controlObject(controlArray(frame.choices, 1)[0], ['finish_reason']);
  const reported = frame.usage;
  controlObject(reported, [
    'prompt_tokens',
    'completion_tokens',
    'total_tokens',
    ...['prompt_tokens_details', 'completion_tokens_details'].filter((key) =>
      Object.hasOwn(reported, key),
    ),
  ]);
  const tokens = terminal(frame, LIMITS.tokens);
  approval(
    payment,
    tokens.output === 0 ? 0n : chargeV2(tokens, lookup.prices),
    lookup,
  );
  return frame;
}
