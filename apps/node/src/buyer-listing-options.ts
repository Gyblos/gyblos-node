import type { PriceDrop } from '@gyblos/buyer/confirmed-listing';
import {
  readConfirmedListings,
  recordConfirmedListing,
  type ListingPrior,
} from '@gyblos/buyer/listing-record';
import type { PromoNotice } from '@gyblos/buyer/promo-notice';
import type { ConfirmedListing } from '@gyblos/buyer/selection-config';
import { PINNED_PRICE_MARGIN_PERCENT } from '@gyblos/core/constants';
import { atomicToUsdc } from '@gyblos/node/node-config-price';

const PRICE_DECIMALS = 2;

function usdc(atomic: string): string {
  const [whole, fraction = ''] = atomicToUsdc(BigInt(atomic)).split('.');
  return `${whole}.${fraction.padEnd(PRICE_DECIMALS, '0')}`;
}

function usdcPrices(prices: PriceDrop['listed']) {
  return {
    input: usdc(prices.inputAtomicPerMtok),
    output: usdc(prices.outputAtomicPerMtok),
  };
}

function priceDropLine({ nodeId, modelId, ...prices }: PriceDrop): string {
  const listed = usdcPrices(prices.listed);
  const live = usdcPrices(prices.live);
  return `Seller ${nodeId} lowered its price for ${modelId}: from ${listed.input} to ${live.input} USDC input and from ${listed.output} to ${live.output} USDC output per million tokens. This question is paid at the lower price.\n`;
}

function promoLine(notice: PromoNotice): string {
  const { accepted, nodeId, modelId } = notice;
  const listed = usdcPrices(notice.listed);
  const live = usdcPrices(notice.live);
  return accepted
    ? `Your promo code lowered the price of this question. Seller ${nodeId} charges ${live.input} USDC input and ${live.output} USDC output per million tokens for ${modelId}, instead of its listed ${listed.input} and ${listed.output}.\n`
    : `Seller ${nodeId} did not accept your promo code, so you paid its listed price for ${modelId}: ${listed.input} USDC input and ${listed.output} USDC output per million tokens.\n`;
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
    onPromo: (notice: PromoNotice) => notify(promoLine(notice)),
    explainSellerRefusal: true,
    ...(values['accept-price-change'] === true
      ? { acceptPriceChange: true }
      : {}),
  };
}
