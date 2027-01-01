import {
  BUYER_TRANSPORT as MODE,
  type BuyerTransport,
} from '@gyblos/config/network';
import type { KnownSeller } from '@gyblos/core/seller-selection';
import { supersedes, type DiscoveredSeller } from '@gyblos/discovery-http';
import { primaryRelayUrl } from '@gyblos/transport-iroh/endpoint';

import type { BuyerDiscoveryState } from './discovery-storage';
import type { StaticControlSeller } from './selection-config';
import { defaultDualRelay } from './seller-address';

function httpsOnly(
  { irohAvailable: _dual, ...seller }: StaticControlSeller,
  httpsOrigin: string,
) {
  return { ...seller, httpsOrigin, relayUrl: null, directAddresses: [] };
}

export function pinnedRoute(seller: StaticControlSeller, mode: BuyerTransport) {
  if (seller.httpsOrigin) {
    if (mode === MODE.HTTPS) return httpsOnly(seller, seller.httpsOrigin);
    if (mode === MODE.AUTO) return seller;
    const {
      irohAvailable,
      httpsOrigin: _origin,
      ...iroh
    } = defaultDualRelay(seller);
    return irohAvailable ? iroh : undefined;
  }
  if (
    mode === MODE.IROH ||
    (mode === MODE.AUTO &&
      (seller.manualTrust || seller.relayUrl || seller.directAddresses.length))
  )
    return seller;
}

function withRelay(seller: StaticControlSeller) {
  if (
    seller.manualTrust === false &&
    !seller.relayUrl &&
    !seller.directAddresses.length
  )
    return { ...seller, relayUrl: primaryRelayUrl() };
  return seller;
}

export function discoveryBatch(staleRoute?: (nodeId: string) => void) {
  const sellers: KnownSeller[] = [];
  const routes = new Map<string, DiscoveredSeller>();
  return {
    sellers,
    routes,
    add(seller: KnownSeller, entry: DiscoveredSeller) {
      sellers.push(seller);
      const held = routes.get(entry.catalog.nodeId);
      if (!held || supersedes(entry, held))
        routes.set(entry.catalog.nodeId, entry);
    },
    routed(
      candidates: StaticControlSeller[],
      state: BuyerDiscoveryState,
      now: number,
      configured: ReadonlySet<string>,
      mode: BuyerTransport,
    ) {
      const ready: StaticControlSeller[] = [];
      for (const seller of candidates) {
        if (mode === MODE.IROH && !seller.httpsOrigin) {
          ready.push(seller);
          continue;
        }
        if (configured.has(seller.nodeId)) {
          const fixed = pinnedRoute(seller, mode);
          if (fixed) {
            ready.push(fixed);
            continue;
          }
          if (seller.manualTrust || seller.httpsOrigin) continue;
        }
        const route = routes.get(seller.nodeId);
        if (!route && mode === MODE.AUTO && state.knownIroh(seller)) {
          ready.push(withRelay(seller));
          continue;
        }
        if (
          !route ||
          route.catalog.owner !== seller.owner ||
          route.catalog.expiresAt <= now ||
          route.presence.expiresAt <= now
        )
          continue;
        if (!state.currentRoute(route, now)) {
          staleRoute?.(seller.nodeId);
          continue;
        }
        if (!route.httpsOrigin) {
          if (
            mode !== MODE.HTTPS &&
            (seller.relayUrl || configured.has(seller.nodeId))
          )
            ready.push(withRelay(seller));
        } else if (mode === MODE.AUTO && route.irohAvailable) {
          ready.push({
            ...withRelay(seller),
            httpsOrigin: route.httpsOrigin,
            irohAvailable: true,
          });
        } else if (mode !== MODE.IROH)
          ready.push(httpsOnly(seller, route.httpsOrigin));
      }
      return ready;
    },
  };
}
export type DiscoveryBatch = ReturnType<typeof discoveryBatch>;
