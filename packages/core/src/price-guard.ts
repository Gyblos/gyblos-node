import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import {
  cachedInputRateV2,
  parseTokenPricesV2,
  tokenPricesV2,
} from '@gyblos/protocol/pricing-v2';

import {
  PINNED_PRICE_MARGIN_PERCENT,
  PRICE_GUARD_VERDICTS,
  type PriceGuardVerdict,
} from './constants';

export interface PriceMove {
  listedAtomicPerMtok: string;
  liveAtomicPerMtok: string;
  changeBasisPoints: number | null;
}
export interface PriceGuardResult {
  verdict: PriceGuardVerdict;
  input: PriceMove;
  cachedInput?: PriceMove;
  output: PriceMove;
}

const BASIS_POINTS = 10_000n;

function roundedBasisPoints(change: bigint, listed: bigint): number {
  const magnitude = change < 0n ? -change : change;
  const rounded = (magnitude * BASIS_POINTS * 2n + listed) / (listed * 2n);
  return Number(change < 0n ? -rounded : rounded);
}

function move(listedValue: string, liveValue: string): PriceMove {
  const listed = BigInt(listedValue);
  const live = BigInt(liveValue);
  return {
    listedAtomicPerMtok: listedValue,
    liveAtomicPerMtok: liveValue,
    changeBasisPoints:
      listed === 0n ? null : roundedBasisPoints(live - listed, listed),
  };
}

export function withinPinnedMargin(change: PriceGuardResult) {
  const percent = 100n;
  return [
    change.input,
    change.output,
    ...(change.cachedInput ? [change.cachedInput] : []),
  ].every(
    (move) =>
      BigInt(move.liveAtomicPerMtok) * percent <=
      BigInt(move.listedAtomicPerMtok) *
        (percent + BigInt(PINNED_PRICE_MARGIN_PERCENT)),
  );
}

export function priceGuard(
  listed: TokenPricesV2,
  live: TokenPricesV2,
): PriceGuardResult {
  const previous = parseTokenPricesV2(tokenPricesV2(listed));
  const current = parseTokenPricesV2(tokenPricesV2(live));
  const input = move(previous.inputAtomicPerMtok, current.inputAtomicPerMtok);
  const output = move(
    previous.outputAtomicPerMtok,
    current.outputAtomicPerMtok,
  );
  const cachedInput =
    previous.cachedInputAtomicPerMtok !== undefined ||
    current.cachedInputAtomicPerMtok !== undefined
      ? move(cachedInputRateV2(previous), cachedInputRateV2(current))
      : undefined;
  const moves = [input, output, ...(cachedInput ? [cachedInput] : [])];
  const rose = moves.some(
    ({ liveAtomicPerMtok, listedAtomicPerMtok }) =>
      BigInt(liveAtomicPerMtok) > BigInt(listedAtomicPerMtok),
  );
  const fell = moves.some(
    ({ liveAtomicPerMtok, listedAtomicPerMtok }) =>
      BigInt(liveAtomicPerMtok) < BigInt(listedAtomicPerMtok),
  );
  return {
    verdict: rose
      ? PRICE_GUARD_VERDICTS.RISE
      : fell
        ? PRICE_GUARD_VERDICTS.DROP
        : PRICE_GUARD_VERDICTS.SAME,
    input,
    output,
    ...(cachedInput && { cachedInput }),
  };
}
