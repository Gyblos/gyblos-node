import { SELLER_HTTPS } from '@gyblos/protocol/constants';
import { HTTPS_PEER } from '@gyblos/protocol/https-peer';
import {
  hasIrohMarker,
  type DiscoveryTransport,
} from '@gyblos/protocol/https-route';

import { INDEX_ERRORS } from './constants';
import { indexFail } from './errors';

export type { DiscoveryTransport as Transport };

export function parseTransport(
  value: string | null,
): DiscoveryTransport | undefined {
  if (value === null) return undefined;
  if (value === HTTPS_PEER.scheme || value === SELLER_HTTPS.auto) return value;
  return indexFail(INDEX_ERRORS.INVALID_QUERY);
}

export function matchesTransport(
  proof: string | undefined,
  transport?: DiscoveryTransport,
) {
  if (transport === SELLER_HTTPS.auto) return true;
  if (transport === HTTPS_PEER.scheme) return !!proof;
  return !proof || hasIrohMarker(proof);
}

export function routeSequence(proof: string | null, sequence: number) {
  if (!proof) return null;
  return hasIrohMarker(proof) ? -sequence : sequence;
}
