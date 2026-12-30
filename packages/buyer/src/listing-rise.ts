import { PRICE_GUARD_VERDICTS } from '@gyblos/core/constants';
import { priceGuard, withinPinnedMargin } from '@gyblos/core/price-guard';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import type { GuardedWinner, ListingGuard } from './confirmed-listing';
import { sameSeller } from './listing-record';
import type { ConfirmedListing } from './selection-config';

export function liveListing(
  winner: GuardedWinner,
  prices = winner.quote.offer.prices,
): ConfirmedListing {
  const { offer } = winner.quote;
  return {
    owner: offer.owner,
    nodeId: winner.nodeId,
    modelId: offer.selection.modelId,
    inputAtomicPerMtok: prices.inputAtomicPerMtok,
    outputAtomicPerMtok: prices.outputAtomicPerMtok,
  };
}

export function riseRefusalFor<Winner extends GuardedWinner>(
  guard: ListingGuard | undefined,
):
  | ((winner: Winner) => Promise<UnsentSellerChoiceError | undefined>)
  | undefined {
  if (guard === undefined || guard.accept || guard.autoCeilings)
    return undefined;
  return async (winner) => {
    const { offer } = winner.quote;
    const live = liveListing(winner);
    const listings = await guard
      .read()
      .catch((): readonly ConfirmedListing[] => []);
    const stored = listings.find((listing) => sameSeller(listing, live));
    if (stored === undefined) return undefined;
    const verdict = priceGuard(stored, offer.prices);
    if (guard.marginNodeId === winner.nodeId && withinPinnedMargin(verdict))
      return undefined;
    return verdict.verdict === PRICE_GUARD_VERDICTS.RISE
      ? new UnsentSellerChoiceError(
          SESSION_CODES.PRICE_CHANGED,
          winner.nodeId,
          verdict,
        )
      : undefined;
  };
}
