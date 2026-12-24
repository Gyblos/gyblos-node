import { isFreePrices } from '@gyblos/node/buyer-quote-execution';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';

import { BUYER_SELECTION_CODES, SELLER_FAILURE_PHASES } from './constants';
import { FreeSelectionFailure } from './free-execution';
import type { selectWinner } from './free-selection';

export function selectAtLevel(
  select: typeof selectWinner,
): typeof selectWinner {
  return async (prepared, options, excluded, signal, request, route) => {
    if (request.lowestReasoning === null)
      return select(prepared, options, excluded, signal, request, route);
    let silent = false;
    const attempt = (wanted: typeof request) =>
      select(
        prepared,
        {
          ...options,
          onSellerFailure: (failure) => {
            silent ||= failure.phase === SELLER_FAILURE_PHASES.TIMEOUT;
            options.onSellerFailure?.(failure);
          },
        },
        excluded,
        signal,
        wanted,
        route,
      );
    const off = {
      ...request,
      reasoning: REASONING_LEVELS.OFF,
      lowestReasoning: null,
    };
    const pinned = route?.pinnedNodeId ?? prepared.config.pinnedNodeId;
    const heldBySilence = (error: unknown) =>
      silent &&
      pinned === undefined &&
      !signal.aborted &&
      error instanceof FreeSelectionFailure &&
      error.decision.code === BUYER_SELECTION_CODES.NO_OFFER;
    for (const wanted of [request, request]) {
      silent = false;
      try {
        const winner = await attempt(wanted);
        const { prices, reasoning } = winner.quote.offer;
        return reasoning !== REASONING_LEVELS.OFF && isFreePrices(prices)
          ? await attempt(off)
          : winner;
      } catch (error) {
        if (!heldBySilence(error)) throw error;
      }
    }
    return attempt(off);
  };
}
