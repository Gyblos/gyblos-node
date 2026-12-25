import {
  buyerQuoteKind,
  limitPrices,
  type BuyerQuoteWinner,
} from '@gyblos/node/buyer-quote-execution';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { refusePriceRise } from './session-seller-choice';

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

export function refuseMaxRise(
  previous: BuyerQuoteWinner,
  next: BuyerQuoteWinner,
) {
  if (maximumRises(previous, next))
    throw new UnsentSellerChoiceError(SESSION_CODES.PRICE_CHANGED, next.nodeId);
}

export function refuseDearer(
  previous: BuyerQuoteWinner,
  next: BuyerQuoteWinner,
) {
  sameTerms(previous, next);
  refusePriceRise(next.nodeId, limitPrices(previous), next.quote.offer.prices);
}
