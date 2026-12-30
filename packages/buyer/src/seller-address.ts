import { httpsDestination } from '@gyblos/node/peer';
import { CONTROL_CODES } from '@gyblos/protocol/constants';
import { controlFail } from '@gyblos/protocol/control-validation';
import type { PeerAddress } from '@gyblos/protocol/peer';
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
export function defaultDualRelay(seller: StaticControlSeller) {
  if (
    seller.irohAvailable &&
    !seller.relayUrl &&
    !seller.directAddresses.length
  )
    return { ...seller, relayUrl: primaryRelayUrl() };
  return seller;
}
export function sellerAddress(
  source: StaticControlSeller,
  relayOnly: boolean,
): PeerAddress {
  const seller = defaultDualRelay(source);
  if (seller.httpsOrigin !== undefined) {
    if (!seller.irohAvailable) {
      if (
        relayOnly ||
        seller.relayUrl !== null ||
        seller.directAddresses.length
      )
        return controlFail(CONTROL_CODES.POLICY);
      return httpsDestination(seller.nodeId, seller.httpsOrigin);
    }
    if (!relayOnly) {
      if (seller.relayUrl) assertConfiguredRelay(seller.relayUrl);
      return {
        ...httpsDestination(seller.nodeId, seller.httpsOrigin),
        irohAvailable: true,
        relayUrl: () => seller.relayUrl,
        directAddresses: () => seller.directAddresses,
      };
    }
  }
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
