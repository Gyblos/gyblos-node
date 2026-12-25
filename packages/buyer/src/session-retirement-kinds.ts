import {
  fallbackPriceCeilings,
  parseBuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import { levelRank } from '@gyblos/core/seller-selection';
import {
  buyerQuoteKind,
  limitPrices,
  type BuyerQuoteWinner,
} from '@gyblos/node/buyer-quote-execution';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  overbilledLately,
  stoppedForOverbilling,
  type OverbilledSellers,
} from './overbilled-sellers';
import { pinnedFallback } from './pinned-policy';

export interface StopSets {
  undelivered?: Set<string>;
  overbilled?: OverbilledSellers;
}

const isFree = (winner: BuyerQuoteWinner) =>
  buyerQuoteKind(winner.quote) === OFFER_PRICING_KINDS.FREE;

const level = ({ quote }: BuyerQuoteWinner) => levelRank(quote.offer.reasoning);

export function refuseStopped(state: StopSets, winner: BuyerQuoteWinner) {
  if (
    state.undelivered?.has(winner.nodeId) ||
    (!isFree(winner) && stoppedForOverbilling(state.overbilled, winner.nodeId))
  )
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
  passedOver?: (winner: BuyerQuoteWinner) => void,
): BuyerRoutePorts<T>['select'] {
  const softPin = pinnedFallback(config);
  const routing = parseBuyerRoutingPolicy(config.routing);
  const moves = routing.onBusy === BUYER_BUSY_POLICIES.REROUTE;
  return async (excluded, signal, policy) => {
    const skipped = new Set(excluded);
    let route = policy;
    let reference: TokenPricesV2 | undefined;
    let doubted: BuyerQuoteWinner | undefined;
    for (;;) {
      let winner: BuyerQuoteWinner;
      try {
        winner = await select(skipped, signal, route);
      } catch (error) {
        signal.throwIfAborted();
        if (doubted) return doubted;
        if (skipped.size === excluded.size || route.awaitClosed) throw error;
        route = { ...route, awaitClosed: true };
        continue;
      }
      const undelivered = state.undelivered?.has(winner.nodeId) ?? false;
      const overbilled =
        !isFree(winner) &&
        stoppedForOverbilling(state.overbilled, winner.nodeId);
      if (overbilled && !undelivered) passedOver?.(winner);
      const doubtful =
        !isFree(winner) &&
        !undelivered &&
        !overbilled &&
        moves &&
        route.pinnedNodeId !== winner.nodeId &&
        overbilledLately(state.overbilled, winner.nodeId);
      if (!undelivered && !overbilled && !doubtful) {
        if (!doubted) return winner;
        return level(winner) < level(doubted)
          ? doubted
          : { ...winner, fallbackPrices: limitPrices(doubted) };
      }
      if (doubtful) doubted ??= winner;
      const unavailable = () => {
        if (doubted) return doubted;
        throw new UnsentSellerChoiceError(
          SESSION_CODES.UNAVAILABLE,
          winner.nodeId,
        );
      };
      if (
        undelivered ||
        skipped.has(winner.nodeId) ||
        (!softPin && route.pinnedNodeId === winner.nodeId)
      )
        return unavailable();
      skipped.add(winner.nodeId);
      reference ??= limitPrices(winner);
      const priceCeilings = fallbackPriceCeilings(
        routing,
        reference,
        policy.priceCeilings,
      );
      if (!priceCeilings) return unavailable();
      route = { ...route, priceCeilings };
      if (route.pinnedNodeId === winner.nodeId)
        route = { ...route, pinnedNodeId: undefined };
    }
  };
}
