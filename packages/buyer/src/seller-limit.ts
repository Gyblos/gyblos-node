import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { CONTROL_CODES } from '@gyblos/protocol/constants';
import { sellerWaitMs } from '@gyblos/transport-iroh/control-refusal';

import { SELLER_FAILURE_PHASES } from './constants';
import { FreeSelectionFailure } from './free-execution';
import { coolingUntil } from './free-memory';
import type { ListingRenewal } from './listing-renewal';
import type { BuyerSelectionConfig } from './selection-config';
import {
  reportSellerFailure,
  type SellerFailure,
  type SellerFailureReporter,
} from './seller-failures';

export function reportedLimit(
  error: unknown,
  nodeId: string,
  { onSellerFailure }: { onSellerFailure?: SellerFailureReporter },
) {
  const limitedMs = sellerWaitMs(error);
  if (limitedMs === undefined) return false;
  reportSellerFailure(onSellerFailure, {
    nodeId,
    phase: SELLER_FAILURE_PHASES.QUOTE,
    code: CONTROL_CODES.LIMIT,
    limitedMs,
  });
  return true;
}

function unverifiedRefusal(
  { code }: FreeSelectionFailure['decision'],
  { pinnedNodeId, sellers }: BuyerSelectionConfig,
  unanswered: ReadonlySet<string>,
  retryAt: number | undefined,
) {
  const unverified = pinnedNodeId
    ? unanswered.has(pinnedNodeId)
    : unanswered.size > 0 &&
      retryAt === undefined &&
      (code === SELLER_SELECTION_CODES.NO_CANDIDATES ||
        sellers.every(({ nodeId }) => unanswered.has(nodeId)));
  return unverified
    ? new FreeSelectionFailure({
        ok: false,
        code: SELLER_SELECTION_CODES.UNVERIFIED,
      })
    : undefined;
}

export function limitedSellers(
  { onSellerFailure: report }: { onSellerFailure?: SellerFailureReporter },
  now: () => number,
) {
  const freeAt = new Map<string, number>();
  let busy = false;
  return {
    onSellerFailure(failure: SellerFailure) {
      if (failure.limitedMs !== undefined) {
        freeAt.set(failure.nodeId, now() + failure.limitedMs);
        return;
      }
      busy ||= failure.code === CONTROL_CODES.BUSY;
      reportSellerFailure(report, failure);
    },
    refused(
      decision: FreeSelectionFailure['decision'],
      config: BuyerSelectionConfig,
      stats: Parameters<typeof coolingUntil>[1],
      renewal: ListingRenewal | undefined,
      { unanswered }: { unanswered: ReadonlySet<string> },
    ) {
      const retryAt = coolingUntil(config.sellers, stats, now());
      const unverified = unverifiedRefusal(
        decision,
        config,
        unanswered,
        retryAt,
      );
      if (unverified) return unverified;
      if (busy || freeAt.size === 0)
        return new FreeSelectionFailure(
          decision,
          retryAt,
          retryAt === undefined && 'detail' in decision
            ? decision.detail
            : undefined,
        );
      const cooldownUntil = Math.min(...freeAt.values());
      renewal?.wait.limited(cooldownUntil - now());
      return new FreeSelectionFailure(
        { ok: false, code: SELLER_SELECTION_CODES.RATE_LIMITED, cooldownUntil },
        cooldownUntil,
      );
    },
  };
}

export const limitReached = (seconds: number) =>
  `You reached this seller's limit of questions per minute. Your question was not sent and nothing was charged. Ask again in ${seconds} s.`;
