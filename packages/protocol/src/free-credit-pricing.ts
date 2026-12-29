import { FREE_CREDIT, type FreeCreditMessage } from './constants';
import { CREDIT_CACHE_DOMAINS } from './free-credit-constants';
import { weightedChargeV2 } from './pricing-v2';

export const hasCacheRate = (value: unknown) =>
  !!value &&
  typeof value === 'object' &&
  Object.hasOwn(value, 'cachedInputUsdMicrosPerMillion');

export const hasCacheCount = (value: unknown) =>
  !!value &&
  typeof value === 'object' &&
  Object.hasOwn(value, 'cachedInputTokens');

export function creditDomain(kind: FreeCreditMessage, payload: object) {
  if ((kind === 'use' || kind === 'reserve') && hasCacheRate(payload))
    return CREDIT_CACHE_DOMAINS[kind];
  if (kind === 'report' && hasCacheCount(payload))
    return CREDIT_CACHE_DOMAINS.report;
  return FREE_CREDIT.messages[kind];
}

export interface FreeCreditUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number | null;
}

export function freeCreditCost(
  prices: {
    inputUsdMicrosPerMillion: number;
    outputUsdMicrosPerMillion: number;
    cachedInputUsdMicrosPerMillion?: number | null;
  },
  {
    inputTokens: input,
    outputTokens: output,
    cachedInputTokens,
  }: FreeCreditUsage,
): bigint {
  const cached = prices.cachedInputUsdMicrosPerMillion;
  return weightedChargeV2(
    { input, output, cachedInputTokens: cachedInputTokens ?? undefined },
    {
      inputAtomicPerMtok: String(prices.inputUsdMicrosPerMillion),
      outputAtomicPerMtok: String(prices.outputUsdMicrosPerMillion),
      ...(cached !== undefined &&
        cached !== null && { cachedInputAtomicPerMtok: String(cached) }),
    },
  );
}
