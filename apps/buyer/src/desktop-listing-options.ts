import {
  readConfirmedListings,
  recordConfirmedListing,
  type ListingPrior,
} from '@gyblos/buyer/listing-record';
import type { ConfirmedListing } from '@gyblos/buyer/selection-config';
import type { HomeEnvironment } from '@gyblos/config';

export function desktopListingOptions(environment: HomeEnvironment) {
  return {
    readListings: () => readConfirmedListings(environment),
    recordListing: (listing: ConfirmedListing, prior?: ListingPrior) =>
      recordConfirmedListing(environment, listing, prior),
  };
}
