import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { isFreePrices } from '@gyblos/node/buyer-quote-execution';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';

import { BUYER_SELECTION_CODES, SELLER_FAILURE_PHASES } from './constants';
import { FreeSelectionFailure } from './free-execution';
import type { selectWinner } from './free-selection';
import type { ListingRenewal } from './listing-renewal';

export const NO_REASONING = {
  reasoning: REASONING_LEVELS.OFF,
  lowestReasoning: null,
} as const;
const sameTurn = (renewal: ListingRenewal | undefined) =>
  renewal && {
    ...renewal,
    wait: {
      ...renewal.wait,
      watching: (report: Parameters<typeof renewal.wait.watching>[0]) =>
        renewal.wait.watching(report, true),
    },
  };
export function selectAtLevel(
  select: typeof selectWinner,
): typeof selectWinner {
  return async (prepared, options, excluded, signal, request, route) => {
    if (request.lowestReasoning === null)
      return select(prepared, options, excluded, signal, request, route);
    let silent = false;
    let refused = false;
    let first: unknown;
    const attempt = (wanted: typeof request) =>
      select(
        prepared,
        {
          ...options,
          ...(first ? { renewal: sameTurn(options.renewal) } : {}),
          onSellerFailure: (failure) => {
            if (failure.reasoning && failure.reasoning !== REASONING_LEVELS.OFF)
              if (failure.phase === SELLER_FAILURE_PHASES.TIMEOUT)
                silent = true;
              else refused = true;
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
    const { NO_CANDIDATES, LEVEL_UNSUPPORTED, RATE_LIMITED, UNVERIFIED } =
      SELLER_SELECTION_CODES;
    const { NO_OFFER } = BUYER_SELECTION_CODES;
    const heldByLevel = (error: unknown) =>
      pinned === undefined &&
      !signal.aborted &&
      (failedWith(error, RATE_LIMITED) ||
        ((silent || refused) && failedWith(error, NO_OFFER)));
    for (let wanted = request; ;) {
      silent = false;
      refused = false;
      try {
        const winner = await attempt(wanted);
        if (first) options.renewal?.wait.limited(undefined);
        const { prices, reasoning } = winner.quote.offer;
        return reasoning !== REASONING_LEVELS.OFF && isFreePrices(prices)
          ? await attempt(off)
          : winner;
      } catch (error) {
        if (wanted === off || !heldByLevel(error)) {
          if (options.renewal?.wait.busyNow().size)
            options.renewal.wait.limited(undefined);
          throw first &&
            failedWith(
              error,
              NO_OFFER,
              NO_CANDIDATES,
              LEVEL_UNSUPPORTED,
              UNVERIFIED,
            )
            ? first
            : error;
        }
        wanted = silent && !first ? request : off;
        first ??= error;
      }
    }
  };
}
