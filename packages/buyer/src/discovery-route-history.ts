import type { KnownSeller } from '@gyblos/core/seller-selection';
import type { DiscoveredSeller } from '@gyblos/discovery-http';

import { BUYER_DISCOVERY } from './constants';
import { matchesDiscovery } from './discovery-admission';
import { unblocked, type DiscoveryRow } from './discovery-state';

interface Route {
  owner: string;
  digest: string;
  listed: number;
  verified: number;
  httpsOrigin?: string;
  iroh: boolean;
}

export function routeHistory(rows: () => ReadonlyMap<string, DiscoveryRow>) {
  const routes = new Map<string, Route>();
  function remembered(nodeId: string, owner: string) {
    const row = rows().get(nodeId);
    const held = routes.get(nodeId);
    return held &&
      row &&
      row.owner === owner &&
      held.owner === owner &&
      held.digest === row.catalogDigest &&
      held.verified === row.highWater &&
      unblocked(row)
      ? held
      : undefined;
  }
  return {
    currentRoute(
      { presence, httpsOrigin, irohAvailable }: DiscoveredSeller,
      now: number,
    ) {
      const { nodeId, owner, sequence, catalogDigest: digest } = presence;
      if (!matchesDiscovery(rows(), presence, now)) return false;
      const iroh = !httpsOrigin || irohAvailable === true;
      if (rows().get(nodeId)?.highWater !== sequence) {
        const held = remembered(nodeId, owner);
        return (
          held?.listed === sequence &&
          held.digest === digest &&
          held.httpsOrigin === httpsOrigin &&
          held.iroh === iroh
        );
      }
      routes.delete(nodeId);
      routes.set(nodeId, {
        owner,
        digest,
        listed: sequence,
        verified: sequence,
        iroh,
        httpsOrigin,
      });
      if (routes.size > BUYER_DISCOVERY.maxStateRows)
        routes.delete(routes.keys().next().value!);
      return true;
    },
    knownIroh({ nodeId, owner }: Pick<DiscoveryRow, 'nodeId' | 'owner'>) {
      return remembered(nodeId, owner)?.iroh === true;
    },
    advance({ presence }: KnownSeller) {
      if (!presence) return;
      const held = routes.get(presence.nodeId);
      if (
        held &&
        held.owner === presence.owner &&
        held.digest === presence.catalogDigest &&
        presence.sequence > held.verified
      )
        held.verified = presence.sequence;
    },
  };
}
