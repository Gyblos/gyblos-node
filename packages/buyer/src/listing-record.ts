import { ROLE_FILES, rolePathIn, type HomeEnvironment } from '@gyblos/config';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { openLocalDiagnostics } from '@gyblos/node/diagnostics-startup';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { createDiagnostics } from '@gyblos/runtime/diagnostics';
import {
  acquireProcessLock,
  type ProcessLock,
} from '@gyblos/runtime/private-file';

import {
  readBuyerConfigDocument,
  writeBuyerConfigDocument,
} from './buyer-config-file';
import { BUYER_LISTING_DIAGNOSTICS, BUYER_SELECTION } from './constants';
import {
  parseBuyerSelectionConfig,
  type ConfirmedListing,
} from './selection-config';

export class UnpricedSellerError extends UnsentSellerChoiceError {
  constructor(nodeId: string) {
    super(SESSION_CODES.UNVERIFIED, nodeId);
  }
}

export const LISTING_RECORD = {
  ADDED: 'added',
  REPLACED: 'replaced',
  UNCHANGED: 'unchanged',
  FULL: 'full',
  MISSING: 'missing',
  CONFLICT: 'conflict',
} as const;
export type ListingRecord =
  (typeof LISTING_RECORD)[keyof typeof LISTING_RECORD];

export type ListingPrior = ConfirmedListing | null;

function record(value: unknown): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value as object));
}

export function sameSeller(
  row: Pick<ConfirmedListing, 'owner' | 'nodeId' | 'modelId'>,
  listing: Pick<ConfirmedListing, 'owner' | 'nodeId' | 'modelId'>,
): boolean {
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

function samePrices(
  row: Pick<ConfirmedListing, 'inputAtomicPerMtok' | 'outputAtomicPerMtok'>,
  listing: Pick<ConfirmedListing, 'inputAtomicPerMtok' | 'outputAtomicPerMtok'>,
): boolean {
  return (
    row.inputAtomicPerMtok === listing.inputAtomicPerMtok &&
    row.outputAtomicPerMtok === listing.outputAtomicPerMtok
  );
}

function matchesPrior(
  known: ConfirmedListing | undefined,
  prior: ListingPrior,
): boolean {
  if (prior === null) return known === undefined;
  return known !== undefined && samePrices(known, prior);
}

export function withConfirmedListing(
  value: unknown,
  listing: ConfirmedListing,
  prior?: ListingPrior,
): { status: ListingRecord; value: Record<string, unknown> } {
  const current = parseBuyerSelectionConfig(value).confirmedListings ?? [];
  const index = current.findIndex((row) => sameSeller(row, listing));
  const known = current[index];
  if (known && samePrices(known, listing))
    return { status: LISTING_RECORD.UNCHANGED, value: record(value) };
  if (prior !== undefined && !matchesPrior(known, prior))
    return { status: LISTING_RECORD.CONFLICT, value: record(value) };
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

export function listingFits(
  listings: readonly ConfirmedListing[],
  listing: ConfirmedListing,
): boolean {
  return (
    listings.some((row) => sameSeller(row, listing)) ||
    listings.length < BUYER_SELECTION.maxConfirmedListings
  );
}

export function recordChosenListing(
  recorder: ((listing: ConfirmedListing) => Promise<unknown>) | undefined,
  choice: BuyerSellerChoice,
): void {
  Promise.resolve()
    .then(() => recorder?.(listingFromChoice(choice)))
    .catch(() => undefined);
}

let queue: Promise<unknown> = Promise.resolve();

type ListingFailure = {
  phase: (typeof BUYER_LISTING_DIAGNOSTICS.phases)[keyof typeof BUYER_LISTING_DIAGNOSTICS.phases];
  code: (typeof BUYER_LISTING_DIAGNOSTICS.codes)[keyof typeof BUYER_LISTING_DIAGNOSTICS.codes];
};

const RECORD_FAILURE: ListingFailure = {
  phase: BUYER_LISTING_DIAGNOSTICS.phases.WRITE,
  code: BUYER_LISTING_DIAGNOSTICS.codes.RECORD_FAILED,
};

const RELEASE_FAILURE: ListingFailure = {
  phase: BUYER_LISTING_DIAGNOSTICS.phases.RELEASE,
  code: BUYER_LISTING_DIAGNOSTICS.codes.RELEASE_FAILED,
};

const READ_FAILURE: ListingFailure = {
  phase: BUYER_LISTING_DIAGNOSTICS.phases.READ,
  code: BUYER_LISTING_DIAGNOSTICS.codes.READ_FAILED,
};

export async function settleListingLock<T>(
  lock: Pick<ProcessLock, 'release'>,
  work: () => Promise<T>,
  reportCleanupFailure: () => Promise<void>,
): Promise<T> {
  let outcome: { ok: true; value: T } | { ok: false; error: unknown };
  try {
    outcome = { ok: true, value: await work() };
  } catch (error) {
    outcome = { ok: false, error };
  }
  await lock
    .release()
    .catch(() => reportCleanupFailure().catch(() => undefined));
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

async function writeConfirmedListing(
  environment: HomeEnvironment,
  listing: ConfirmedListing,
  prior: ListingPrior | undefined,
): Promise<ListingRecord> {
  const { exists } = await checkBuyerInit(environment);
  if (!exists) return LISTING_RECORD.MISSING;
  const lock = await acquireProcessLock(
    rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
  );
  return settleListingLock(
    lock,
    async () => {
      const document = await readBuyerConfigDocument(environment);
      if (!document) return LISTING_RECORD.MISSING;
      const next = withConfirmedListing(document.value, listing, prior);
      if (
        next.status === LISTING_RECORD.UNCHANGED ||
        next.status === LISTING_RECORD.FULL ||
        next.status === LISTING_RECORD.CONFLICT
      )
        return next.status;
      await lock.verify();
      await writeBuyerConfigDocument(document.path, next.value);
      return next.status;
    },
    () => reportListingFailure(environment, RELEASE_FAILURE),
  );
}

async function reportListingFailure(
  environment: HomeEnvironment,
  failure: ListingFailure,
): Promise<void> {
  const log = await openLocalDiagnostics(environment, P2P_ROLES.BUYER).catch(
    () => undefined,
  );
  if (!log) return;
  const catalog = BUYER_LISTING_DIAGNOSTICS;
  try {
    createDiagnostics({
      component: catalog.component,
      operation: catalog.operation,
      phases: Object.values(catalog.phases),
      codes: Object.values(catalog.codes),
      sink: log.write,
    })
      .start()
      .report(failure);
  } finally {
    await log.close();
  }
}

async function writeReportingFailure(
  environment: HomeEnvironment,
  listing: ConfirmedListing,
  prior: ListingPrior | undefined,
): Promise<ListingRecord> {
  try {
    return await writeConfirmedListing(environment, listing, prior);
  } catch (error) {
    await reportListingFailure(environment, RECORD_FAILURE).catch(
      () => undefined,
    );
    throw error;
  }
}

export async function readConfirmedListings(
  environment: HomeEnvironment,
): Promise<readonly ConfirmedListing[]> {
  try {
    const document = await readBuyerConfigDocument(environment);
    if (!document) return [];
    return parseBuyerSelectionConfig(document.value).confirmedListings ?? [];
  } catch (error) {
    await reportListingFailure(environment, READ_FAILURE).catch(
      () => undefined,
    );
    throw error;
  }
}

export function recordConfirmedListing(
  environment: HomeEnvironment,
  listing: ConfirmedListing,
  prior?: ListingPrior,
): Promise<ListingRecord> {
  const result = queue.then(() =>
    writeReportingFailure(environment, listing, prior),
  );
  queue = result.catch(() => undefined);
  return result;
}

const KEPT_LISTINGS: readonly ListingRecord[] = [
  LISTING_RECORD.ADDED,
  LISTING_RECORD.REPLACED,
  LISTING_RECORD.UNCHANGED,
];

export function listingAccess(
  readListings: () => Promise<readonly ConfirmedListing[]>,
  recordListing?: (
    listing: ConfirmedListing,
    prior?: ListingPrior,
  ) => Promise<unknown>,
) {
  return {
    read: async () => {
      try {
        return await readListings();
      } catch {
        throw new UnsentSellerChoiceError(SESSION_CODES.UNVERIFIED);
      }
    },
    record: async (listing: ConfirmedListing, prior: ListingPrior) => {
      let status: unknown;
      try {
        status = recordListing
          ? await recordListing(listing, prior)
          : undefined;
      } catch {
        throw new UnsentSellerChoiceError(
          SESSION_CODES.UNVERIFIED,
          listing.nodeId,
        );
      }
      if (!KEPT_LISTINGS.some((kept) => kept === status))
        throw new UnsentSellerChoiceError(
          SESSION_CODES.UNVERIFIED,
          listing.nodeId,
        );
    },
  };
}
