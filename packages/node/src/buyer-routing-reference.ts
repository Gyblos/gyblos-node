// Only an active request's independently verified quote may bound fallback while its transport is occupied.
// This is price authority for the same listing only, never trust or execution authorization for a new request.
import {
  fallbackPriceCeilings,
  type BuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';

import { PaidBuyerError } from './buyer-paid-error';
import { limitPrices, type BuyerQuoteWinner } from './buyer-quote-execution';
import { PAID_BUYER_CODES } from './constants';

// The exact listing one request prices (its selection, reasoning, network and asset), as an opaque key.
// A busy seller's price reference bounds another request's fallback only when both keys match.
export interface BuyerRouteScope {
  key: string;
  priceCeilings?: TokenPricesV2;
  nodeId?: string;
}
export interface BuyerRouteSelection {
  // Host may ignore only a known busy cooldown while refreshing this exact queued seller.
  waitingFor?: string;
  sellerBusy?: boolean;
  pinnedNodeId?: string;
  priceCeilings: TokenPricesV2;
  maxAtomic?: string;
  question?: QuestionBound | undefined;
}
export interface QuestionBound {
  maxTokens: number;
  inputTokens(): Promise<number>;
  openAtomic?(nodeId: string): Promise<string | undefined>;
  longInput?: { refusedBy: Set<string> };
  keyAtomic?(): string;
}

export function createRoutingReferences(now: () => number = Date.now) {
  const entries = new Map<
    string,
    {
      owner: symbol;
      // The listing the quote priced; only a request for that same listing may borrow it.
      key: string | undefined;
      issuedAt: number;
      expiresAt: number;
      prices: TokenPricesV2;
    }
  >();
  return {
    remember(winner: BuyerQuoteWinner, owner: symbol, key?: string) {
      const offer = winner.quote.offer;
      entries.set(winner.nodeId, {
        owner,
        key,
        issuedAt: offer.issuedAt,
        expiresAt: offer.expiresAt,
        prices: { ...limitPrices(winner) },
      });
    },
    get(nodeId: string, owner: symbol | undefined, key?: string) {
      const entry = entries.get(nodeId);
      const current = now();
      return entry &&
        entry.owner === owner &&
        entry.key === key &&
        entry.issuedAt <= current &&
        current < entry.expiresAt
        ? { ...entry.prices }
        : undefined;
    },
    clear(nodeId: string, owner: symbol) {
      if (entries.get(nodeId)?.owner === owner) entries.delete(nodeId);
    },
  };
}

export function nextQuoteCeilings(
  policy: BuyerRoutingPolicy,
  winner: BuyerQuoteWinner,
  current: TokenPricesV2,
  freeResend: boolean,
  waits: boolean,
) {
  if (freeResend) return winner.quote.offer.prices;
  if (policy.onBusy === BUYER_BUSY_POLICIES.WAIT && !waits)
    throw new PaidBuyerError(PAID_BUYER_CODES.UNAVAILABLE);
  return fallbackPriceCeilings(policy, limitPrices(winner), current)!;
}

export function exceedsCeilings(
  winner: BuyerQuoteWinner,
  ceilings: TokenPricesV2,
) {
  const { prices } = winner.quote.offer;
  return (
    BigInt(prices.inputAtomicPerMtok) > BigInt(ceilings.inputAtomicPerMtok) ||
    BigInt(prices.outputAtomicPerMtok) > BigInt(ceilings.outputAtomicPerMtok)
  );
}
