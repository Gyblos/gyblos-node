import {
  assertConfiguredRelay,
  irohAddress,
  primaryRelayUrl,
} from '@gyblos/transport-iroh/endpoint';

import type { StaticControlSeller } from './selection-config';

export function restoredSellerAddress(
  nodeId: string,
  owner: string,
  relayOnly: boolean,
) {
  return sellerAddress(
    { nodeId, owner, relayUrl: primaryRelayUrl(), directAddresses: [] },
    relayOnly,
  );
}
export function sellerAddress(seller: StaticControlSeller, relayOnly: boolean) {
  if (seller.relayUrl) assertConfiguredRelay(seller.relayUrl);
  return irohAddress(
    seller.nodeId,
    seller.relayUrl,
    relayOnly ? [] : seller.directAddresses,
  );
}
export function relayAllowed(origin: string) {
  try {
    assertConfiguredRelay(origin);
    return true;
  } catch {
    return false;
  }
}
