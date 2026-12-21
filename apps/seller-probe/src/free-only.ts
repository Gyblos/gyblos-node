import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';

export function freeOnlyDiscovery(
  config: Pick<BuyerSelectionConfig, 'request' | 'discovery'>,
): string {
  return config.discovery?.baseUrl ?? '';
}
