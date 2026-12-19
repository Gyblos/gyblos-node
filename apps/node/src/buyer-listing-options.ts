import type { PriceDrop } from '@gyblos/buyer/confirmed-listing';
import {
  readConfirmedListings,
  recordConfirmedListing,
  type ListingPrior,
} from '@gyblos/buyer/listing-record';
import type { ConfirmedListing } from '@gyblos/buyer/selection-config';
import { PINNED_PRICE_MARGIN_PERCENT } from '@gyblos/core/constants';

function priceDropLine(drop: PriceDrop): string {
  const { listed, live } = drop;
  return `Seller ${drop.nodeId} lowered its price for ${drop.modelId}: input ${listed.inputAtomicPerMtok} -> ${live.inputAtomicPerMtok}, output ${listed.outputAtomicPerMtok} -> ${live.outputAtomicPerMtok} (atomic units per million tokens). This question is paid at the lower price.\n`;
}

export const listingFlags = {
  'accept-price-change': { type: 'boolean', default: false },
  'price-tolerance': { type: 'string' },
  'auto-price-ceilings': { type: 'boolean', default: false },
} as const;

interface ListingFlags {
  seller?: string;
  'accept-price-change'?: boolean;
  'price-tolerance'?: string;
  'auto-price-ceilings'?: boolean;
}

export function validListingFlags(values: ListingFlags) {
  const margin = values['price-tolerance'];
  if (values['auto-price-ceilings'])
    return (
      values.seller === undefined &&
      margin === undefined &&
      !values['accept-price-change']
    );
  return (
    margin === undefined ||
    (margin === String(PINNED_PRICE_MARGIN_PERCENT) &&
      !!values.seller &&
      !values['accept-price-change'])
  );
}

export function listingOptions(
  values: ListingFlags,
  notify: (line: string) => void,
) {
  return {
    ...(values['price-tolerance'] && { allowPinnedMargin: true }),
    ...(values['auto-price-ceilings'] && { autoPriceCeilings: true }),
    readListings: () => readConfirmedListings(process.env),
    recordListing: (listing: ConfirmedListing, prior?: ListingPrior) =>
      recordConfirmedListing(process.env, listing, prior),
    onPriceDrop: (drop: PriceDrop) => notify(priceDropLine(drop)),
    ...(values['accept-price-change'] === true
      ? { acceptPriceChange: true }
      : {}),
  };
}
