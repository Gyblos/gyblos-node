import { PRICE_GUARD_VERDICTS } from '@gyblos/core/constants';
import { priceGuard, withinPinnedMargin } from '@gyblos/core/price-guard';
import type { KnownSeller } from '@gyblos/core/seller-selection';
import {
  isFreePrices,
  listedPrices,
  type BuyerQuoteWinner,
} from '@gyblos/node/buyer-quote-execution';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import type { FreeWinner } from './free-execution';
import {
  listingAccess,
  listingFits,
  sameSeller,
  UnpricedSellerError,
  type ListingPrior,
} from './listing-record';
import { affordableRouteSelect } from './quote-selection';
import type { ConfirmedListing } from './selection-config';
import type { BuyerStartupOptions } from './session-requirements';
import { refusePriceRise } from './session-seller-choice';

export interface IndexListing extends TokenPricesV2 {
  owner: string;
  nodeId: string;
  modelId: string;
  variant: string | null;
  quantization: string | null;
  contextTokens: number;
}

export interface GuardedWinner {
  nodeId: string;
  listedPrices?: TokenPricesV2;
  listed?: readonly IndexListing[];
  indexPartial?: boolean;
  quote: {
    offer: {
      owner: string;
      selection: {
        modelId: string;
        variant: string | null;
        quantization: string | null;
      };
      model: { contextTokens: number };
      prices: TokenPricesV2;
    };
  };
}

export interface PriceDrop {
  nodeId: string;
  modelId: string;
  listed: TokenPricesV2;
  live: TokenPricesV2;
}

interface HeldListing {
  expected: ListingPrior;
  write?: { listing: ConfirmedListing; prior: ListingPrior };
  drop?: PriceDrop;
}

export interface ListingGuard {
  accept: boolean;
  pinned: boolean;
  marginNodeId?: string;
  autoCeilings?: TokenPricesV2;
  read(): Promise<readonly ConfirmedListing[]>;
  record(listing: ConfirmedListing, prior: ListingPrior): Promise<void>;
  onDrop?: (drop: PriceDrop) => void;
  held: Map<string, HeldListing>;
}

function listingKey(
  listing: Pick<ConfirmedListing, 'owner' | 'nodeId' | 'modelId'>,
): string {
  return JSON.stringify([listing.owner, listing.nodeId, listing.modelId]);
}

function indexListings(
  sellers: readonly Pick<KnownSeller, 'catalog'>[],
  nodeId: string,
  modelId: string,
): IndexListing[] {
  const ofNode = sellers.filter(({ catalog }) => catalog.nodeId === nodeId);
  const newest = Math.max(-1, ...ofNode.map(({ catalog }) => catalog.sequence));
  return ofNode.flatMap(({ catalog }) =>
    catalog.sequence !== newest
      ? []
      : catalog.models
          .filter((model) => model.modelId === modelId)
          .map((model) => ({
            owner: catalog.owner,
            nodeId: catalog.nodeId,
            modelId: model.modelId,
            variant: model.variant,
            quantization: model.quantization,
            contextTokens: model.contextTokens,
            inputAtomicPerMtok: model.pricing.inputAtomicPerMtok,
            outputAtomicPerMtok: model.pricing.outputAtomicPerMtok,
          })),
  );
}

function referenceFor<Winner extends GuardedWinner>(
  guard: ListingGuard,
  winner: Winner,
  live: ConfirmedListing,
): ConfirmedListing {
  const { offer } = winner.quote;
  if (!guard.accept && winner.indexPartial)
    throw new UnpricedSellerError(winner.nodeId);
  const rows = (winner.listed ?? []).filter((row) => sameSeller(row, live));
  const [row] = rows;
  if (rows.length === 0 && (guard.accept || !guard.pinned)) return live;
  if (rows.length === 0) throw new UnpricedSellerError(winner.nodeId);
  const terms = new Set(
    rows.map((entry) =>
      JSON.stringify([
        entry.variant,
        entry.quantization,
        entry.contextTokens,
        entry.inputAtomicPerMtok,
        entry.outputAtomicPerMtok,
      ]),
    ),
  );
  if (
    terms.size !== 1 ||
    row === undefined ||
    row.variant !== offer.selection.variant ||
    row.quantization !== offer.selection.quantization ||
    row.contextTokens !== offer.model.contextTokens
  )
    throw new UnsentSellerChoiceError(SESSION_CODES.UNVERIFIED, winner.nodeId);
  return {
    ...live,
    inputAtomicPerMtok: row.inputAtomicPerMtok,
    outputAtomicPerMtok: row.outputAtomicPerMtok,
  };
}

function liveListing(winner: GuardedWinner): ConfirmedListing {
  const { offer } = winner.quote;
  return {
    owner: offer.owner,
    nodeId: winner.nodeId,
    modelId: offer.selection.modelId,
    inputAtomicPerMtok: offer.prices.inputAtomicPerMtok,
    outputAtomicPerMtok: offer.prices.outputAtomicPerMtok,
  };
}

export async function guardConfirmedListing<Winner extends GuardedWinner>(
  guard: ListingGuard,
  winner: Winner,
): Promise<Winner> {
  const { offer } = winner.quote;
  if (isFreePrices(offer.prices)) return winner;
  if (guard.autoCeilings) {
    refusePriceRise(winner.nodeId, guard.autoCeilings, offer.prices);
    return winner;
  }
  const live = liveListing(winner);
  const listings = await guard.read();
  const stored = listings.find((listing) => sameSeller(listing, live));
  const reference = stored ?? referenceFor(guard, winner, live);
  const verdict = guard.accept
    ? priceGuard(reference, offer.prices)
    : refusePriceRise(
        winner.nodeId,
        reference,
        offer.prices,
        stored !== undefined && guard.marginNodeId === winner.nodeId,
      );
  const rose = verdict.verdict === PRICE_GUARD_VERDICTS.RISE;
  const write = guard.accept
    ? stored === undefined || rose
      ? { ...live, ...listedPrices(winner) }
      : undefined
    : stored === undefined
      ? reference
      : undefined;
  const prior: ListingPrior = stored ?? null;
  if (write !== undefined && !listingFits(listings, write))
    throw new UnsentSellerChoiceError(SESSION_CODES.UNVERIFIED, winner.nodeId);
  const drop: PriceDrop | undefined =
    verdict.verdict === PRICE_GUARD_VERDICTS.DROP
      ? {
          nodeId: winner.nodeId,
          modelId: offer.selection.modelId,
          listed: {
            inputAtomicPerMtok: reference.inputAtomicPerMtok,
            outputAtomicPerMtok: reference.outputAtomicPerMtok,
          },
          live: {
            inputAtomicPerMtok: offer.prices.inputAtomicPerMtok,
            outputAtomicPerMtok: offer.prices.outputAtomicPerMtok,
          },
        }
      : undefined;
  guard.held.set(listingKey(live), {
    expected: guard.accept ? prior : reference,
    ...(guard.accept && write !== undefined
      ? { write: { listing: write, prior } }
      : {}),
    ...(drop ? { drop } : {}),
  });
  if (write !== undefined && !guard.accept) await guard.record(write, prior);
  return winner;
}

export async function recheckListing(
  guard: ListingGuard,
  winner: GuardedWinner,
) {
  const live = liveListing(winner);
  if (guard.autoCeilings) {
    refusePriceRise(live.nodeId, guard.autoCeilings, live);
    return;
  }
  const held = guard.held.get(listingKey(live));
  if (!held)
    throw new UnsentSellerChoiceError(SESSION_CODES.UNVERIFIED, live.nodeId);
  const current = (await guard.read()).find((row) => sameSeller(row, live));
  if (!current) {
    if (!held.expected) return;
    throw new UnsentSellerChoiceError(SESSION_CODES.UNVERIFIED, live.nodeId);
  }
  const change = priceGuard(held.expected ?? live, current);
  if (change.verdict !== PRICE_GUARD_VERDICTS.SAME)
    throw new UnsentSellerChoiceError(
      SESSION_CODES.PRICE_CHANGED,
      live.nodeId,
      change,
    );
}

export async function settleConfirmedListing(
  guard: ListingGuard,
  winner: GuardedWinner,
): Promise<void> {
  const key = listingKey(liveListing(winner));
  const held = guard.held.get(key);
  if (held === undefined) return;
  guard.held.delete(key);
  if (held.drop) notifyDrop(guard.onDrop, held.drop);
  if (held.write)
    await guard
      .record(held.write.listing, held.write.prior)
      .catch(() => undefined);
}

function notifyDrop(onDrop: ListingGuard['onDrop'], drop: PriceDrop): void {
  try {
    onDrop?.(drop);
  } catch {
    return;
  }
}

export function indexCapture() {
  const sellers: KnownSeller[] = [];
  let partial = true;
  return {
    verified: (seller: KnownSeller) => {
      sellers.push(seller);
    },
    indexRead: (complete: boolean) => {
      partial = !complete;
    },
    winner: (
      won: { candidate: { nodeId: string }; quote: FreeWinner['quote'] },
      seller: FreeWinner['seller'],
    ): FreeWinner => ({
      nodeId: won.candidate.nodeId,
      quote: won.quote,
      ...(seller ? { seller } : {}),
      listed: indexListings(
        sellers,
        won.candidate.nodeId,
        won.quote.offer.selection.modelId,
      ),
      indexPartial: partial,
    }),
  };
}

export function guardedSelect<
  Args extends unknown[],
  Winner extends GuardedWinner,
>(
  select: (...args: Args) => Promise<Winner>,
  guard: ListingGuard | undefined,
): (...args: Args) => Promise<Winner> {
  if (guard === undefined) return select;
  return async (...args: Args) =>
    guardConfirmedListing(guard, await select(...args));
}

function riseRefusalFor<Winner extends GuardedWinner>(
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

export function guardedAffordableSelect<
  Route,
  Input,
  Winner extends GuardedWinner & BuyerQuoteWinner,
>(
  select: (
    excluded: ReadonlySet<string>,
    signal: AbortSignal,
    route: Route,
  ) => Promise<Winner>,
  manager: {
    preflight: (
      quote: Winner['quote'],
      input: Input,
      signal: AbortSignal,
    ) => Promise<void>;
  },
  input: Input,
  guard: ListingGuard | undefined,
) {
  return guardedSelect(
    affordableRouteSelect(
      select,
      manager,
      input,
      riseRefusalFor(guard),
      guard?.autoCeilings,
    ),
    guard,
  );
}

export function listingGuardFor(
  options: Pick<
    BuyerStartupOptions,
    | 'readListings'
    | 'recordListing'
    | 'acceptPriceChange'
    | 'onPriceDrop'
    | 'allowPinnedMargin'
    | 'autoPriceCeilings'
  >,
  pinnedNodeId: string | undefined,
  maxAtomic: string,
  choice: BuyerSellerChoice | undefined,
  ceilings?: TokenPricesV2,
): ListingGuard | undefined {
  if (
    options.readListings === undefined ||
    choice !== undefined ||
    maxAtomic === '0'
  )
    return undefined;
  const { onPriceDrop, recordListing, readListings } = options;
  return {
    accept: options.acceptPriceChange === true,
    pinned: pinnedNodeId !== undefined,
    ...listingAccess(readListings, recordListing),
    ...(options.allowPinnedMargin &&
      pinnedNodeId && { marginNodeId: pinnedNodeId }),
    ...(options.autoPriceCeilings &&
      !pinnedNodeId &&
      ceilings && { autoCeilings: ceilings }),
    ...(onPriceDrop ? { onDrop: onPriceDrop } : {}),
    held: new Map(),
  };
}
