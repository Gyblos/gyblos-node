// Routes an independently verified signed quote without reselecting inside either execution port.
// Only a proven-unsent attempt may return undefined; every other failure ends this request.
import {
  updatePriceCeilingsV2,
  withinPriceCeilingsV2,
} from '@gyblos/core/pricing-v2';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';
import type {
  SignedOfferV2,
  TokenPricesV2,
} from '@gyblos/protocol/control-types';
import { parseOfferV2 } from '@gyblos/protocol/offer-v2';
import { idleTimeout } from '@gyblos/runtime/idle-timeout';

import { PaidBuyerError } from './buyer-paid-error';
import { BUYER_PAID_TIMEOUTS, PAID_BUYER_CODES } from './constants';
import { bounded } from './operation';
import { markRequestWinner } from './request-timing';

export interface BuyerQuoteWinner {
  nodeId: string;
  quote: SignedOfferV2;
  listedPrices?: TokenPricesV2;
  fallbackPrices?: TokenPricesV2;
  raisedFrom?: TokenPricesV2;
  fundedInstead?: true;
}
export type AnswerClock = Pick<
  ReturnType<typeof idleTimeout>,
  'pause' | 'refresh'
>;
export interface BuyerQuoteDependencies<T> {
  enter(): () => void;
  unresolved(): Promise<boolean>;
  retry?(nodeId: string): boolean;
  // This trusted port verifies identity, signatures, correlation, freshness and buyer policy.
  select(
    excluded: ReadonlySet<string>,
    signal: AbortSignal,
    clock: AnswerClock,
  ): Promise<BuyerQuoteWinner>;
  free(
    winner: BuyerQuoteWinner,
    signal: AbortSignal,
    progress: () => void,
  ): Promise<T | undefined>;
  paid(
    winner: BuyerQuoteWinner,
    signal: AbortSignal,
    progress: () => void,
  ): Promise<T | undefined>;
}
export function limitPrices({
  quote,
  listedPrices,
}: {
  quote: { offer: { prices: TokenPricesV2 } };
  listedPrices?: TokenPricesV2;
}): TokenPricesV2 {
  const { prices } = quote.offer;
  return isFreePrices(prices) || !listedPrices
    ? prices
    : updatePriceCeilingsV2(prices, listedPrices);
}
export const fallbackReference = (winner: BuyerQuoteWinner) =>
  winner.fallbackPrices ?? limitPrices(winner);
export function exceedsCeilings(
  winner: BuyerQuoteWinner,
  ceilings: TokenPricesV2,
) {
  const { prices } = winner.quote.offer;
  return !withinPriceCeilingsV2(prices, ceilings);
}
export function isFreePrices(prices: TokenPricesV2): boolean {
  return (
    prices.inputAtomicPerMtok === '0' && prices.outputAtomicPerMtok === '0'
  );
}
export function buyerQuoteKind(quote: SignedOfferV2) {
  const offer = parseOfferV2(quote.offer);
  const free = isFreePrices(offer.prices);
  if (free !== (offer.maxAtomic === '0'))
    throw new PaidBuyerError(PAID_BUYER_CODES.UNAVAILABLE);
  return free ? OFFER_PRICING_KINDS.FREE : OFFER_PRICING_KINDS.PAID;
}
export async function executeBuyerQuote<T>(
  dependencies: BuyerQuoteDependencies<T>,
  external?: AbortSignal,
) {
  const release = dependencies.enter();
  const idle = new AbortController();
  const timer = idleTimeout(
    () => idle.abort(new DOMException('Request timed out', 'TimeoutError')),
    BUYER_PAID_TIMEOUTS.requestMs,
  );
  const signal = AbortSignal.any([
    idle.signal,
    ...(external ? [external] : []),
  ]);
  try {
    const excluded = new Set<string>();
    while (!signal.aborted) {
      if (await bounded(dependencies.unresolved(), signal))
        throw new PaidBuyerError(PAID_BUYER_CODES.UNRESOLVED);
      signal.throwIfAborted();
      const winner = await bounded(
        dependencies.select(excluded, signal, timer),
        signal,
      );
      signal.throwIfAborted();
      if (excluded.has(winner.nodeId) && !dependencies.retry?.(winner.nodeId))
        break;
      excluded.add(winner.nodeId);
      markRequestWinner();
      const kind = buyerQuoteKind(winner.quote);
      const free = kind === OFFER_PRICING_KINDS.FREE;
      const result = free
        ? await dependencies.free(winner, signal, timer.refresh)
        : await dependencies.paid(winner, signal, timer.refresh);
      signal.throwIfAborted();
      if (result !== undefined) return { kind, result };
    }
    signal.throwIfAborted();
    throw new PaidBuyerError(PAID_BUYER_CODES.UNAVAILABLE);
  } finally {
    timer.close();
    release();
  }
}
