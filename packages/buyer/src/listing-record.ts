import { ROLE_FILES, rolePathIn, type HomeEnvironment } from '@gyblos/config';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

import {
  readBuyerConfigDocument,
  writeBuyerConfigDocument,
} from './buyer-config-file';
import { BUYER_SELECTION } from './constants';
import {
  parseBuyerSelectionConfig,
  type ConfirmedListing,
} from './selection-config';

export const LISTING_RECORD = {
  ADDED: 'added',
  REPLACED: 'replaced',
  UNCHANGED: 'unchanged',
  FULL: 'full',
  MISSING: 'missing',
} as const;
export type ListingRecord =
  (typeof LISTING_RECORD)[keyof typeof LISTING_RECORD];

function record(value: unknown): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value as object));
}

function sameSeller(row: ConfirmedListing, listing: ConfirmedListing): boolean {
  return (
    row.owner === listing.owner &&
    row.nodeId === listing.nodeId &&
    row.modelId === listing.modelId
  );
}

export function listingFromChoice(choice: BuyerSellerChoice): ConfirmedListing {
  return {
    owner: choice.owner,
    nodeId: choice.nodeId,
    modelId: choice.modelId,
    inputAtomicPerMtok: choice.inputAtomicPerMtok,
    outputAtomicPerMtok: choice.outputAtomicPerMtok,
  };
}

export function withConfirmedListing(
  value: unknown,
  listing: ConfirmedListing,
): { status: ListingRecord; value: Record<string, unknown> } {
  const current = parseBuyerSelectionConfig(value).confirmedListings ?? [];
  const index = current.findIndex((row) => sameSeller(row, listing));
  const known = current[index];
  if (
    known &&
    known.inputAtomicPerMtok === listing.inputAtomicPerMtok &&
    known.outputAtomicPerMtok === listing.outputAtomicPerMtok
  )
    return { status: LISTING_RECORD.UNCHANGED, value: record(value) };
  if (index < 0 && current.length >= BUYER_SELECTION.maxConfirmedListings)
    return { status: LISTING_RECORD.FULL, value: record(value) };
  const rows =
    index < 0
      ? [...current, listing]
      : current.map((row, position) => (position === index ? listing : row));
  return {
    status: index < 0 ? LISTING_RECORD.ADDED : LISTING_RECORD.REPLACED,
    value: { ...record(value), confirmedListings: rows },
  };
}

export function recordChosenListing(
  recorder: ((listing: ConfirmedListing) => Promise<unknown>) | undefined,
  choice: BuyerSellerChoice,
): void {
  recorder?.(listingFromChoice(choice))?.catch(() => undefined);
}

export async function recordConfirmedListing(
  environment: HomeEnvironment,
  listing: ConfirmedListing,
): Promise<ListingRecord> {
  const { exists } = await checkBuyerInit(environment);
  if (!exists) return LISTING_RECORD.MISSING;
  const lock = await acquireProcessLock(
    rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
  );
  try {
    const document = await readBuyerConfigDocument(environment);
    if (!document) return LISTING_RECORD.MISSING;
    const next = withConfirmedListing(document.value, listing);
    if (
      next.status === LISTING_RECORD.UNCHANGED ||
      next.status === LISTING_RECORD.FULL
    )
      return next.status;
    await lock.verify();
    await writeBuyerConfigDocument(document.path, next.value);
    return next.status;
  } finally {
    await lock.release();
  }
}
