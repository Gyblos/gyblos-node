import { updatePriceCeilingsV2 } from '@gyblos/core/pricing-v2';
import {
  buyerQuoteKind,
  limitPrices,
  type BuyerQuoteWinner,
} from '@gyblos/node/buyer-quote-execution';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import type { ListingGuard } from './confirmed-listing';
import { lowerCeilings, refusePriceRise } from './session-seller-choice';

export function sameTerms<Winner extends BuyerQuoteWinner>(
  previous: Winner,
  next: Winner,
): void {
  if (
    next.nodeId !== previous.nodeId ||
    buyerQuoteKind(next.quote) !== buyerQuoteKind(previous.quote)
  )
    throw new UnsentSellerChoiceError(SESSION_CODES.BINDING, previous.nodeId);
}

export const maximumRises = (
  previous: BuyerQuoteWinner,
  next: BuyerQuoteWinner,
) =>
  BigInt(next.quote.offer.maxAtomic) > BigInt(previous.quote.offer.maxAtomic);

export const UNBOUNDED_PRICE_CEILINGS = {
  inputAtomicPerMtok: PUBLIC_RECORD_LIMITS.maxAtomic,
  outputAtomicPerMtok: PUBLIC_RECORD_LIMITS.maxAtomic,
};
export function routedLimits(
  winner: BuyerQuoteWinner,
  route: TokenPricesV2,
  request: TokenPricesV2,
  guard: ListingGuard | undefined,
  chosen: boolean,
) {
  const limits = lowerCeilings(route, request);
  if (guard?.marginNodeId === winner.nodeId) return limits;
  if (guard?.autoCeilings) return lowerCeilings(limits, guard.autoCeilings);
  if (limits.cachedInputAtomicPerMtok === undefined) return undefined;
  const confirmed = limitPrices(winner);
  const bounded = lowerCeilings(limits, confirmed);
  return chosen
    ? {
        ...confirmed,
        cachedInputAtomicPerMtok: bounded.cachedInputAtomicPerMtok,
      }
    : bounded;
}

export function renewalPrices(
  previous: BuyerQuoteWinner,
  limits: TokenPricesV2 = UNBOUNDED_PRICE_CEILINGS,
) {
  return updatePriceCeilingsV2(previous.quote.offer.prices, limits);
}
export function refuseMaxRise(
  previous: BuyerQuoteWinner,
  next: BuyerQuoteWinner,
  limits: TokenPricesV2,
) {
  if (maximumRises(previous, next))
    throw new UnsentSellerChoiceError(SESSION_CODES.PRICE_CHANGED, next.nodeId);
  if (limits.cachedInputAtomicPerMtok !== undefined)
    refusePriceRise(next.nodeId, limits, next.quote.offer.prices);
}

export function refuseDearer(
  previous: BuyerQuoteWinner,
  next: BuyerQuoteWinner,
) {
  sameTerms(previous, next);
  refusePriceRise(next.nodeId, limitPrices(previous), next.quote.offer.prices);
}
