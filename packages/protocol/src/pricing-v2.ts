// Parses explicit per-million v2 prices; never accepts or converts per-token wire terms.
import { CACHE_USAGE_OPTION, V2_PRICING } from './constants';
import type { PublicPricesV2, TokenPricesV2 } from './control-types';
import {
  controlAddress,
  controlAtomic,
  controlFail,
  controlInteger,
  controlNetwork,
  controlObject,
} from './control-validation';

const CACHE_RATE = 'cachedInputAtomicPerMtok';

export function parseTokenPricesV2(value: unknown): TokenPricesV2 {
  const cached =
    !!value && typeof value === 'object' && Object.hasOwn(value, CACHE_RATE);
  const fields = controlObject(value, [
    'inputAtomicPerMtok',
    'outputAtomicPerMtok',
    ...(cached ? [CACHE_RATE] : []),
  ]);
  const prices: TokenPricesV2 = {
    inputAtomicPerMtok: controlAtomic(fields.inputAtomicPerMtok),
    outputAtomicPerMtok: controlAtomic(fields.outputAtomicPerMtok),
  };
  if (cached) {
    const rate = controlAtomic(fields.cachedInputAtomicPerMtok);
    if (BigInt(rate) > BigInt(prices.inputAtomicPerMtok)) return controlFail();
    prices.cachedInputAtomicPerMtok = rate;
  }
  return prices;
}

export function cacheUsageEnabled({
  options,
}: {
  options?: readonly string[];
}): boolean {
  return options?.includes(CACHE_USAGE_OPTION) === true;
}

export function parseQuotedPrices(
  value: unknown,
  options: readonly string[] | undefined,
) {
  const prices = parseTokenPricesV2(value);
  if (
    prices.cachedInputAtomicPerMtok !== undefined &&
    !options?.includes(CACHE_USAGE_OPTION)
  )
    return controlFail();
  return prices;
}

export function parsePublicPricesV2(value: unknown): PublicPricesV2 {
  const prices = controlObject(value, [
    'network',
    'asset',
    'unit',
    'inputAtomicPerMtok',
    'outputAtomicPerMtok',
  ]);
  if (prices.unit !== V2_PRICING.unit) return controlFail();
  return {
    network: controlNetwork(prices.network),
    asset: controlAddress(prices.asset),
    unit: V2_PRICING.unit,
    ...parseTokenPricesV2({
      inputAtomicPerMtok: prices.inputAtomicPerMtok,
      outputAtomicPerMtok: prices.outputAtomicPerMtok,
    }),
  };
}
export function tokenPricesV2({
  inputAtomicPerMtok,
  outputAtomicPerMtok,
  cachedInputAtomicPerMtok,
}: TokenPricesV2): TokenPricesV2 {
  return {
    inputAtomicPerMtok,
    outputAtomicPerMtok,
    ...(cachedInputAtomicPerMtok !== undefined && { cachedInputAtomicPerMtok }),
  };
}

export function cachedInputRateV2(prices: TokenPricesV2): string {
  return prices.cachedInputAtomicPerMtok ?? prices.inputAtomicPerMtok;
}

export function weightedChargeV2(
  {
    input,
    output,
    cachedInputTokens,
  }: { input: number; output: number; cachedInputTokens?: number },
  prices: TokenPricesV2,
): bigint {
  const cached = controlInteger(
    cachedInputTokens === undefined ? 0 : cachedInputTokens,
    0,
    input,
  );
  const weighted =
    BigInt(input - cached) * BigInt(prices.inputAtomicPerMtok) +
    BigInt(cached) * BigInt(cachedInputRateV2(prices)) +
    BigInt(output) * BigInt(prices.outputAtomicPerMtok);
  const denominator = BigInt(V2_PRICING.tokensPerUnit);
  return (weighted + denominator - 1n) / denominator;
}
