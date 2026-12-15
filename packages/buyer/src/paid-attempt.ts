import { PRICE_GUARD_VERDICTS } from '@gyblos/core/constants';
import { priceGuard } from '@gyblos/core/price-guard';
import {
  ExpiredFundedQuoteError,
  type OpeningProgress,
} from '@gyblos/node/batch-buyer';
import type { BuyerQuoteWinner } from '@gyblos/node/buyer-quote-execution';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

export async function requotedPaidAttempt<Winner, T>(
  run: (winner: Winner) => Promise<T>,
  winner: Winner,
  requote: (winner: Winner) => Promise<Winner>,
): Promise<T> {
  try {
    return await run(winner);
  } catch (error) {
    if (!(error instanceof ExpiredFundedQuoteError)) throw error;
    return run(await requote(winner));
  }
}

export function requotedPrice<
  Winner extends {
    nodeId: string;
    quote: { offer: { prices: TokenPricesV2 } };
  },
>(confirmed: TokenPricesV2, next: Winner): Winner {
  const guard = priceGuard(
    {
      inputAtomicPerMtok: confirmed.inputAtomicPerMtok,
      outputAtomicPerMtok: confirmed.outputAtomicPerMtok,
    },
    {
      inputAtomicPerMtok: next.quote.offer.prices.inputAtomicPerMtok,
      outputAtomicPerMtok: next.quote.offer.prices.outputAtomicPerMtok,
    },
  );
  if (guard.verdict === PRICE_GUARD_VERDICTS.RISE)
    throw new UnsentSellerChoiceError(
      SESSION_CODES.PRICE_CHANGED,
      next.nodeId,
      guard,
    );
  return next;
}

export function paidRequote(
  select: BuyerRoutePorts<unknown>['select'],
  signal: AbortSignal,
  priceCeilings: TokenPricesV2,
  sellerChoice: boolean,
): (previous: BuyerQuoteWinner) => Promise<BuyerQuoteWinner> {
  return async (previous) => {
    const next = await select(new Set(), signal, {
      pinnedNodeId: previous.nodeId,
      priceCeilings,
    });
    return sellerChoice
      ? next
      : requotedPrice(previous.quote.offer.prices, next);
  };
}

export function withOpeningActivity<
  Options extends { onOpeningProgress?: (progress: OpeningProgress) => void },
>(
  state: {
    readonly selections: ReadonlyMap<
      string,
      { readonly progress?: () => void }
    >;
  },
  options: Options,
): Options {
  const sink = options.onOpeningProgress;
  return {
    ...options,
    onOpeningProgress: (progress: OpeningProgress) => {
      for (const selection of state.selections.values()) selection.progress?.();
      sink?.(progress);
    },
  };
}
