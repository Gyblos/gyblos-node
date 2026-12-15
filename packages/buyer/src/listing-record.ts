import { ROLE_FILES, rolePathIn, type HomeEnvironment } from '@gyblos/config';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import { openLocalDiagnostics } from '@gyblos/node/diagnostics-startup';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { createDiagnostics } from '@gyblos/runtime/diagnostics';
import { acquireProcessLock, type ProcessLock } from '@gyblos/runtime/private-file';

import {
  readBuyerConfigDocument,
  writeBuyerConfigDocument,
} from './buyer-config-file';
import { BUYER_LISTING_DIAGNOSTICS, BUYER_SELECTION } from './constants';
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
  Promise.resolve()
    .then(() => recorder?.(listingFromChoice(choice)))
    .catch(() => undefined);
}

let queue: Promise<unknown> = Promise.resolve();

export async function settleListingLock<T>(
  lock: Pick<ProcessLock, 'release'>,
  work: () => Promise<T>,
  reportCleanupFailure: () => Promise<void>,
): Promise<T> {
  try {
    return await work();
  } finally {
    await lock.release();
  }
}

async function writeConfirmedListing(
  environment: HomeEnvironment,
  listing: ConfirmedListing,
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
      const next = withConfirmedListing(document.value, listing);
      if (
        next.status === LISTING_RECORD.UNCHANGED ||
        next.status === LISTING_RECORD.FULL
      )
        return next.status;
      await lock.verify();
      await writeBuyerConfigDocument(document.path, next.value);
      return next.status;
    },
    async () => undefined,
  );
}

async function reportRecordFailure(
  environment: HomeEnvironment,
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
      phases: [catalog.phase],
      codes: [catalog.code],
      sink: log.write,
    })
      .start()
      .report({ phase: catalog.phase, code: catalog.code });
  } finally {
    await log.close();
  }
}

async function writeReportingFailure(
  environment: HomeEnvironment,
  listing: ConfirmedListing,
): Promise<ListingRecord> {
  try {
    return await writeConfirmedListing(environment, listing);
  } catch (error) {
    await reportRecordFailure(environment).catch(() => undefined);
    throw error;
  }
}

export function recordConfirmedListing(
  environment: HomeEnvironment,
  listing: ConfirmedListing,
): Promise<ListingRecord> {
  const result = queue.then(() => writeReportingFailure(environment, listing));
  queue = result.catch(() => undefined);
  return result;
}
