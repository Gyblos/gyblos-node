import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { controlAtomic } from '@gyblos/protocol/control-validation';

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
  return [change.input, change.output].every(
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
  const listedInput = controlAtomic(listed.inputAtomicPerMtok);
  const listedOutput = controlAtomic(listed.outputAtomicPerMtok);
  const liveInput = controlAtomic(live.inputAtomicPerMtok);
  const liveOutput = controlAtomic(live.outputAtomicPerMtok);
  const rose =
    BigInt(liveInput) > BigInt(listedInput) ||
    BigInt(liveOutput) > BigInt(listedOutput);
  const fell =
    BigInt(liveInput) < BigInt(listedInput) ||
    BigInt(liveOutput) < BigInt(listedOutput);
  return {
    verdict: rose
      ? PRICE_GUARD_VERDICTS.RISE
      : fell
        ? PRICE_GUARD_VERDICTS.DROP
        : PRICE_GUARD_VERDICTS.SAME,
    input: move(listedInput, liveInput),
    output: move(listedOutput, liveOutput),
  };
}
