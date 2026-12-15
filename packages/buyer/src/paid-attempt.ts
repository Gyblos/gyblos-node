import {
  ExpiredFundedQuoteError,
  type OpeningProgress,
} from '@gyblos/node/batch-buyer';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { RetiredSellerChannel } from './session-retirement';
import { refusePriceRise } from './session-seller-choice';
import { sellerRefusal } from './usable-channel-choice';

interface PricedWinner {
  nodeId: string;
  quote: { offer: { prices: TokenPricesV2 } };
}

type RouteSelect<Winner> = (
  excluded: ReadonlySet<string>,
  signal: AbortSignal,
  route: Parameters<BuyerRoutePorts<unknown>['select']>[2],
) => Promise<Winner>;

export async function requotedPaidAttempt<Winner extends { nodeId: string }, T>(
  run: (winner: Winner) => Promise<T>,
  winner: Winner,
  requote: (winner: Winner) => Promise<Winner>,
): Promise<T> {
  try {
    return await run(winner);
  } catch (error) {
    if (!(error instanceof ExpiredFundedQuoteError)) throw error;
    const attempt = await requote(winner);
    try {
      return await run(attempt);
    } catch (failure) {
      throw terminalRequoteError(failure, attempt.nodeId);
    }
  }
}

export function terminalRequoteError(error: unknown, nodeId: string): unknown {
  if (error instanceof RetiredSellerChannel || sellerRefusal(error, nodeId))
    return new UnsentSellerChoiceError(SESSION_CODES.UNAVAILABLE, nodeId);
  return error;
}

export function requotedPrice<Winner extends PricedWinner>(
  confirmed: TokenPricesV2,
  next: Winner,
): Winner {
  refusePriceRise(next.nodeId, confirmed, next.quote.offer.prices);
  return next;
}

export function paidRequote<Winner extends PricedWinner>(
  select: RouteSelect<Winner>,
  signal: AbortSignal,
  priceCeilings: TokenPricesV2,
  sellerChoice: boolean,
): (previous: Winner) => Promise<Winner> {
  return async (previous) => {
    const next = await select(new Set(), signal, {
      pinnedNodeId: previous.nodeId,
      waitingFor: previous.nodeId,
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
