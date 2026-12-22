import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';

import { FREE_ATOMIC, SELLER_PROBE_CODES, SellerProbeError } from './constants';

export function freeOnlyDiscovery(config: {
  request: Pick<BuyerSelectionConfig['request'], 'maxAtomic' | 'priceCeilings'>;
  discovery?: Pick<
    NonNullable<BuyerSelectionConfig['discovery']>,
    'baseUrl' | 'paidAuto'
  >;
}): string {
  const { request, discovery } = config;
  if (
    request.maxAtomic !== FREE_ATOMIC ||
    request.priceCeilings.inputAtomicPerMtok !== FREE_ATOMIC ||
    request.priceCeilings.outputAtomicPerMtok !== FREE_ATOMIC ||
    !discovery ||
    discovery.paidAuto
  )
    throw new SellerProbeError(SELLER_PROBE_CODES.NOT_FREE);
  return discovery.baseUrl;
}
