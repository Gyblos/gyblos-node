import {
  fallbackPriceCeilings,
  parseBuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import {
  buyerQuoteKind,
  listedPrices,
  type BuyerQuoteWinner,
} from '@gyblos/node/buyer-quote-execution';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { pinnedFallback } from './pinned-policy';

export interface StopSets {
  undelivered?: Set<string>;
  overbilled?: Set<string>;
}

const isFree = (winner: BuyerQuoteWinner) =>
  buyerQuoteKind(winner.quote) === OFFER_PRICING_KINDS.FREE;

export function refuseStopped(state: StopSets, winner: BuyerQuoteWinner) {
  const stopped = [...(state.undelivered ?? [])];
  if (!isFree(winner)) stopped.push(...(state.overbilled ?? []));
  if (stopped.includes(winner.nodeId))
    throw new UnsentSellerChoiceError(SESSION_CODES.UNAVAILABLE, winner.nodeId);
}

export function handOff(state: StopSets, next: BuyerQuoteWinner | undefined) {
  if (next && state.undelivered?.has(next.nodeId))
    throw new UnsentSellerChoiceError(SESSION_CODES.UNAVAILABLE, next.nodeId);
  return next;
}

export function stopGuard<T>(
  state: StopSets,
  select: BuyerRoutePorts<T>['select'],
  config: Parameters<typeof pinnedFallback>[0],
): BuyerRoutePorts<T>['select'] {
  const softPin = pinnedFallback(config);
  const routing = parseBuyerRoutingPolicy(config.routing);
  return async (excluded, signal, policy) => {
    const skipped = new Set(excluded);
    let route = policy;
    let reference: TokenPricesV2 | undefined;
    for (;;) {
      const winner = await select(skipped, signal, route);
      const undelivered = state.undelivered?.has(winner.nodeId) ?? false;
      const overbilled =
        !isFree(winner) && (state.overbilled?.has(winner.nodeId) ?? false);
      if (!undelivered && !overbilled) return winner;
      if (
        undelivered ||
        skipped.has(winner.nodeId) ||
        (!softPin && route.pinnedNodeId === winner.nodeId)
      )
        throw new UnsentSellerChoiceError(
          SESSION_CODES.UNAVAILABLE,
          winner.nodeId,
        );
      skipped.add(winner.nodeId);
      reference ??= listedPrices(winner);
      const priceCeilings = fallbackPriceCeilings(
        routing,
        reference,
        policy.priceCeilings,
      );
      if (!priceCeilings)
        throw new UnsentSellerChoiceError(
          SESSION_CODES.UNAVAILABLE,
          winner.nodeId,
        );
      route = { ...route, priceCeilings };
      if (route.pinnedNodeId === winner.nodeId)
        route = { ...route, pinnedNodeId: undefined };
    }
  };
}
