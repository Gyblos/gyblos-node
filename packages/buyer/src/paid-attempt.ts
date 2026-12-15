import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import {
  buyerQuoteKind,
  type BuyerQuoteWinner,
} from '@gyblos/node/buyer-quote-execution';
import {
  UnsentSellerBusyError,
  type BuyerRouteSelection,
} from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { RetiredSellerChannel } from './session-retirement';
import { refusePriceRise } from './session-seller-choice';
import {
  FundedChannelShortfallError,
  sellerRefusal,
} from './usable-channel-choice';

interface PricedWinner {
  nodeId: string;
  quote: { offer: { prices: TokenPricesV2 } };
}

type RouteSelect<Winner> = (
  excluded: ReadonlySet<string>,
  signal: AbortSignal,
  route: BuyerRouteSelection,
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
  if (error instanceof InsufficientWalletBalanceError)
    return new FundedChannelShortfallError(error.shortfall);
  if (
    error instanceof UnsentSellerBusyError ||
    error instanceof RetiredSellerChannel ||
    sellerRefusal(error, nodeId)
  )
    return new UnsentSellerChoiceError(SESSION_CODES.UNAVAILABLE, nodeId);
  return error;
}

function requoteFailure(error: unknown): unknown {
  if (error instanceof InsufficientWalletBalanceError)
    return new FundedChannelShortfallError(error.shortfall);
  if (
    error instanceof UnsentSellerChoiceError &&
    (error.code === SESSION_CODES.PRICE_CHANGED ||
      error.code === SESSION_CODES.BINDING)
  )
    return error;
  return new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
}

function sameTerms<Winner extends BuyerQuoteWinner>(
  previous: Winner,
  next: Winner,
): Winner {
  if (
    next.nodeId !== previous.nodeId ||
    buyerQuoteKind(next.quote) !== buyerQuoteKind(previous.quote)
  )
    throw new UnsentSellerChoiceError(SESSION_CODES.BINDING, previous.nodeId);
  return next;
}

export function requotedPrice<Winner extends PricedWinner>(
  confirmed: TokenPricesV2,
  next: Winner,
): Winner {
  refusePriceRise(next.nodeId, confirmed, next.quote.offer.prices);
  return next;
}

export function paidRequote<Winner extends BuyerQuoteWinner>(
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
    }).catch((error: unknown) => {
      signal.throwIfAborted();
      throw requoteFailure(error);
    });
    sameTerms(previous, next);
    return sellerChoice
      ? next
      : requotedPrice(previous.quote.offer.prices, next);
  };
}
