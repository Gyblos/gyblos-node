import { sellerHttpsSettings } from '@gyblos/node/buyer-config-toml';
import { controlArray, controlText } from '@gyblos/protocol/control-validation';

import { BUYER_SELECTION } from './constants';

export const STATIC_ROUTE_FIELDS = [
  'httpsOrigin',
  'irohAvailable',
  'relayUrl',
  'directAddresses',
] as const;

export function staticSellerRoutes(seller: Record<string, unknown>) {
  const https = seller.httpsOrigin !== undefined;
  const relayUrl =
    seller.relayUrl === null || (https && seller.relayUrl === undefined)
      ? null
      : controlText(seller.relayUrl, BUYER_SELECTION.endpointCharacters);
  const directAddresses =
    https && seller.directAddresses === undefined
      ? []
      : controlArray(
          seller.directAddresses,
          BUYER_SELECTION.directAddresses,
        ).map((value) =>
          controlText(value, BUYER_SELECTION.directAddressCharacters),
        );
  return {
    relayUrl,
    directAddresses,
    ...sellerHttpsSettings(
      seller.httpsOrigin,
      seller.irohAvailable,
      relayUrl,
      directAddresses,
    ),
  };
}
