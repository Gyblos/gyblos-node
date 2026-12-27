import { constants } from 'node:http2';

import { BUYER_TRANSPORT, buyerTransport } from '@gyblos/config/network';
import { DISCOVERY_ERROR_CODES, DiscoveryError } from '@gyblos/discovery-http';
import { batchFail } from '@gyblos/protocol/batch-channel';
import {
  SESSION_CODES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { resolveDiscoveredSeller } from './discovery';
import { pinnedRoute } from './discovery-routes';
import type { StaticControlSeller } from './selection-config';
import type { PreparedBuyerSelection } from './selection-runtime';
import { restoredSellerAddress, sellerAddress } from './seller-address';

type Prepared = Pick<
  PreparedBuyerSelection,
  'config' | 'identity' | 'discovery'
>;
type Binding = Pick<PaymentSessionTerms, 'sellerNodeId' | 'owner'>;

function outage(error: unknown) {
  return (
    error instanceof DiscoveryError &&
    (error.code === DISCOVERY_ERROR_CODES.NETWORK ||
      error.code === DISCOVERY_ERROR_CODES.TIMEOUT ||
      error.code === DISCOVERY_ERROR_CODES.RATE_LIMITED ||
      error.code === DISCOVERY_ERROR_CODES.UNAVAILABLE ||
      (error.code === DISCOVERY_ERROR_CODES.HTTP_STATUS &&
        error.status !== undefined &&
        error.status >= constants.HTTP_STATUS_INTERNAL_SERVER_ERROR))
  );
}

export function sessionDestination(
  { prepared, relayOnly }: { prepared: Prepared; relayOnly: boolean },
  {
    selections,
  }: { selections: ReadonlyMap<string, { seller?: StaticControlSeller }> },
  resolve = resolveDiscoveredSeller,
) {
  const { config } = prepared;
  const mode = relayOnly
    ? BUYER_TRANSPORT.IROH
    : (config.discovery?.transport ?? buyerTransport(process.env));
  const httpsOnly = new WeakSet<Binding>();
  return (terms: Binding) => {
    const { sellerNodeId: nodeId, owner } = terms;
    return async (signal: AbortSignal) => {
      signal.throwIfAborted();
      const saved = config.sellers.find((seller) => seller.nodeId === nodeId);
      if (saved && saved.owner !== owner)
        return batchFail(SESSION_CODES.BINDING);
      let seller: StaticControlSeller | undefined =
        saved && pinnedRoute(saved, mode);
      if (!seller && (saved?.manualTrust || saved?.httpsOrigin))
        return batchFail(SESSION_CODES.UNAVAILABLE);
      seller ??= [...selections.values()].find(
        (winner) =>
          winner.seller?.nodeId === nodeId && winner.seller.owner === owner,
      )?.seller;
      if (!seller) {
        if (
          mode === BUYER_TRANSPORT.IROH ||
          (!config.discovery &&
            mode === BUYER_TRANSPORT.AUTO &&
            !httpsOnly.has(terms))
        )
          return restoredSellerAddress(nodeId, owner, relayOnly);
        try {
          seller = await resolve(prepared, { nodeId, owner }, { signal });
        } catch (error) {
          signal.throwIfAborted();
          if (
            mode === BUYER_TRANSPORT.AUTO &&
            !httpsOnly.has(terms) &&
            outage(error)
          )
            return restoredSellerAddress(nodeId, owner, relayOnly);
          return batchFail(SESSION_CODES.UNAVAILABLE);
        }
        signal.throwIfAborted();
        if (!seller) return batchFail(SESSION_CODES.UNAVAILABLE);
      }
      if (seller.nodeId !== nodeId || seller.owner !== owner)
        return batchFail(SESSION_CODES.BINDING);
      if (seller.httpsOrigin && !seller.irohAvailable) httpsOnly.add(terms);
      else httpsOnly.delete(terms);
      if (
        (mode === BUYER_TRANSPORT.HTTPS && !seller.httpsOrigin) ||
        (mode === BUYER_TRANSPORT.IROH && httpsOnly.has(terms))
      )
        return batchFail(SESSION_CODES.UNAVAILABLE);
      return sellerAddress(seller, relayOnly);
    };
  };
}
