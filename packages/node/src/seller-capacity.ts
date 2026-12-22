import { GenerationSlots } from '@gyblos/core/generation-slots';

import type { SellerLimits } from './node-config-limits';

export function sellerCapacity({
  maxConcurrentRequests: limit,
  transport,
}: SellerLimits) {
  const perOffer = limit ?? 1;
  return {
    perOffer,
    slots: limit === undefined ? undefined : new GenerationSlots(limit),
    operations: perOffer > 1 ? transport.maxConcurrent : 1,
  };
}
