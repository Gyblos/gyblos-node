// Calculates bounded per-million v2 charges with one ceiling over the complete weighted usage.
// Does not authorize or execute payments, and never changes legacy per-token metering.
import {
  CONTROL_CODES,
  PUBLIC_RECORD_LIMITS,
  V2_PRICING,
} from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import {
  controlAtomic,
  controlFail,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  cachedInputRateV2,
  parseTokenPricesV2,
  weightedChargeV2,
} from '@gyblos/protocol/pricing-v2';

export function updatePriceCeilingsV2(
  previous: TokenPricesV2 | undefined,
  next: TokenPricesV2,
): TokenPricesV2 {
  const cap = previous?.cachedInputAtomicPerMtok;
  if (cap === undefined || next.cachedInputAtomicPerMtok !== undefined)
    return next;
  return {
    ...next,
    cachedInputAtomicPerMtok:
      BigInt(cap) < BigInt(next.inputAtomicPerMtok)
        ? cap
        : next.inputAtomicPerMtok,
  };
}

export function withinPriceCeilingsV2(
  prices: TokenPricesV2,
  ceilings: TokenPricesV2,
): boolean {
  return (
    BigInt(prices.inputAtomicPerMtok) <= BigInt(ceilings.inputAtomicPerMtok) &&
    BigInt(prices.outputAtomicPerMtok) <=
      BigInt(ceilings.outputAtomicPerMtok) &&
    BigInt(cachedInputRateV2(prices)) <= BigInt(cachedInputRateV2(ceilings))
  );
}

function boundedAmount(value: bigint): bigint {
  if (value > BigInt(PUBLIC_RECORD_LIMITS.maxAtomic))
    return controlFail(CONTROL_CODES.LIMIT);
  return value;
}
export function chargeV2(counts: unknown, rates: unknown): bigint {
  const hasCache =
    !!counts &&
    typeof counts === 'object' &&
    Object.hasOwn(counts, 'cachedInputTokens');
  const usage = controlObject(counts, [
    'input',
    'output',
    ...(hasCache ? ['cachedInputTokens'] : []),
  ]);
  const input = controlInteger(
    usage.input,
    0,
    PUBLIC_RECORD_LIMITS.maxContextTokens,
  );
  const output = controlInteger(
    usage.output,
    0,
    PUBLIC_RECORD_LIMITS.maxContextTokens,
  );
  const prices = parseTokenPricesV2(rates);
  const cachedInputTokens = hasCache
    ? controlInteger(usage.cachedInputTokens, 0, input)
    : undefined;
  return boundedAmount(
    weightedChargeV2({ input, output, cachedInputTokens }, prices),
  );
}

export function chargeUsageV2(
  {
    inputTokens,
    outputTokens,
    cachedInputTokens,
  }: { inputTokens: number; outputTokens: number; cachedInputTokens?: number },
  prices: TokenPricesV2,
): bigint {
  return chargeV2(
    {
      input: inputTokens,
      output: outputTokens,
      ...(cachedInputTokens !== undefined && { cachedInputTokens }),
    },
    prices,
  );
}

export function questionMaximumAtomic(
  inputTokens: number,
  maxTokens: number,
  prices: TokenPricesV2,
  ceiling: string,
): string {
  try {
    const bound = chargeV2(
      { input: Math.max(1, inputTokens), output: maxTokens },
      prices,
    );
    return bound < BigInt(ceiling) ? String(bound) : ceiling;
  } catch {
    return ceiling;
  }
}
// Advertises the existing fixed v1 price exactly in v2 units; not an offer/payment conversion.
export function atomicPerTokenPricesV2(value: unknown): TokenPricesV2 {
  const prices = controlObject(value, ['inputAtomic', 'outputAtomic']);
  const scale = BigInt(V2_PRICING.tokensPerUnit);
  return {
    inputAtomicPerMtok: boundedAmount(
      BigInt(controlAtomic(prices.inputAtomic)) * scale,
    ).toString(),
    outputAtomicPerMtok: boundedAmount(
      BigInt(controlAtomic(prices.outputAtomic)) * scale,
    ).toString(),
  };
}
