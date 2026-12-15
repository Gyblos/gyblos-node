import type { PriceDrop } from '@gyblos/buyer/confirmed-listing';
import {
  readConfirmedListings,
  recordConfirmedListing,
  type ListingPrior,
} from '@gyblos/buyer/listing-record';
import type { ConfirmedListing } from '@gyblos/buyer/selection-config';

function priceDropLine(drop: PriceDrop): string {
  const { listed, live } = drop;
  return `Seller ${drop.nodeId} lowered its price for ${drop.modelId}: input ${listed.inputAtomicPerMtok} -> ${live.inputAtomicPerMtok}, output ${listed.outputAtomicPerMtok} -> ${live.outputAtomicPerMtok} (atomic units per million tokens). This question is paid at the lower price.\n`;
}

export function listingOptions(
  values: { 'accept-price-change'?: boolean },
  notify: (line: string) => void,
) {
  return {
    readListings: () => readConfirmedListings(process.env),
    recordListing: (listing: ConfirmedListing, prior?: ListingPrior) =>
      recordConfirmedListing(process.env, listing, prior),
    onPriceDrop: (drop: PriceDrop) => notify(priceDropLine(drop)),
    ...(values['accept-price-change'] === true
      ? { acceptPriceChange: true }
      : {}),
  };
}
