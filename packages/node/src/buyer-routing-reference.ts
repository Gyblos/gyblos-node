// Only an active request's independently verified quote may bound fallback while its transport is occupied.
// This is price authority for the same listing only, never trust or execution authorization for a new request.
import {
  fallbackPriceCeilings,
  lowestPrices,
  type BuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';

import { PaidBuyerError } from './buyer-paid-error';
import {
  exceedsCeilings,
  fallbackReference,
  limitPrices,
  type BuyerQuoteWinner,
} from './buyer-quote-execution';
import { PAID_BUYER_CODES } from './constants';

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
  maximumCeilings?: TokenPricesV2;
  maxAtomic?: string;
  awaitClosed?: true;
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
  return fallbackPriceCeilings(policy, fallbackReference(winner), current)!;
}

export interface RaisedCeilings {
  priceCeilings: TokenPricesV2;
  freeCeilings?: TokenPricesV2;
  raised?: { nodeId: string; others: TokenPricesV2 };
  quoted?: { nodeId: string; prices: TokenPricesV2 };
}
export function ceilingsFor(
  { priceCeilings, raised, freeCeilings }: RaisedCeilings,
  nodeId: string | undefined,
) {
  if (freeCeilings) return freeCeilings;
  return raised && raised.nodeId !== nodeId
    ? lowestPrices(raised.others, priceCeilings)
    : priceCeilings;
}
export function winnerCeilings(request: RaisedCeilings, nodeId: string) {
  const { quoted } = request;
  const limits = ceilingsFor(request, nodeId);
  return quoted?.nodeId === nodeId
    ? lowestPrices(quoted.prices, limits)
    : limits;
}
export function keepRaised(
  { raised }: RaisedCeilings,
  winner: BuyerQuoteWinner,
): BuyerQuoteWinner {
  return raised?.nodeId === winner.nodeId &&
    exceedsCeilings(winner, raised.others)
    ? { ...winner, raisedFrom: raised.others }
    : winner;
}
export function exceedsRaised(
  request: RaisedCeilings,
  winner: BuyerQuoteWinner,
  maximum: TokenPricesV2,
) {
  const { nodeId, raisedFrom } = winner;
  if (raisedFrom) {
    const others = lowestPrices(raisedFrom, ceilingsFor(request, undefined));
    request.raised = { nodeId, others };
    request.priceCeilings = maximum;
    request.quoted = undefined;
  }
  return exceedsCeilings(winner, winnerCeilings(request, nodeId));
}
