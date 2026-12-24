import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { isFreePrices } from '@gyblos/node/buyer-quote-execution';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';

import { BUYER_SELECTION_CODES, SELLER_FAILURE_PHASES } from './constants';
import { FreeSelectionFailure } from './free-execution';
import type { selectWinner } from './free-selection';

export const NO_REASONING = {
  reasoning: REASONING_LEVELS.OFF,
  lowestReasoning: null,
} as const;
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
            silent ||=
              failure.phase === SELLER_FAILURE_PHASES.TIMEOUT &&
              failure.reasoning !== undefined &&
              failure.reasoning !== REASONING_LEVELS.OFF;
            options.onSellerFailure?.(failure);
          },
        },
        excluded,
        signal,
        wanted,
        route,
      );
    const off = { ...request, ...NO_REASONING };
    const pinned = route?.pinnedNodeId ?? prepared.config.pinnedNodeId;
    const failedWith = (error: unknown, ...codes: string[]) =>
      error instanceof FreeSelectionFailure &&
      codes.includes(error.decision.code);
    const heldBySilence = (error: unknown) =>
      silent &&
      pinned === undefined &&
      !signal.aborted &&
      failedWith(
        error,
        BUYER_SELECTION_CODES.NO_OFFER,
        SELLER_SELECTION_CODES.RATE_LIMITED,
      );
    let first: unknown;
    for (const wanted of [request, request, off]) {
      silent = false;
      try {
        const winner = await attempt(wanted);
        if (first) options.renewal?.wait.limited(undefined);
        const { prices, reasoning } = winner.quote.offer;
        return reasoning !== REASONING_LEVELS.OFF && isFreePrices(prices)
          ? await attempt(off)
          : winner;
      } catch (error) {
        const { NO_CANDIDATES, LEVEL_UNSUPPORTED } = SELLER_SELECTION_CODES;
        if (first && failedWith(error, NO_CANDIDATES, LEVEL_UNSUPPORTED))
          throw first;
        if (!heldBySilence(error)) throw error;
        first ??= error;
      }
    }
    throw first;
  };
}
