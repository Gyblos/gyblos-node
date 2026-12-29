import type { PriceGuardResult, PriceMove } from '@gyblos/core/price-guard';

function moveWire(move: PriceMove) {
  return {
    listed_atomic_per_mtok: move.listedAtomicPerMtok,
    live_atomic_per_mtok: move.liveAtomicPerMtok,
    change_basis_points: move.changeBasisPoints,
  };
}

export function priceChangeWire(result: PriceGuardResult) {
  return {
    verdict: result.verdict,
    input: moveWire(result.input),
    ...(result.cachedInput && { cached_input: moveWire(result.cachedInput) }),
    output: moveWire(result.output),
  };
}
