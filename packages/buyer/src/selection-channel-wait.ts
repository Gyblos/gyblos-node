import { CONTROL_CODES } from '@gyblos/protocol/constants';

import { BUYER_SELECTION } from './constants';
import type {
  SelectionDecision,
  VerifiedSelectionDependencies,
} from './selection';
import type { BuyerSelectionConfig } from './selection-config';
import { channelSeller } from './selection-question';
import { recordQuote } from './selection-snapshots';
import {
  reportSellerFailure,
  type SellerFailureCode,
  type SellerFailureReporter,
} from './seller-failures';

const CHANNEL_WAIT = {
  limitMs: 6_000,
  pausesMs: BUYER_SELECTION.renewalWaitsMs.filter(
    (waitMs) => waitMs < BUYER_SELECTION.windowMs,
  ),
} as const;

export function channelWait(
  config: BuyerSelectionConfig,
  dependencies: Pick<
    VerifiedSelectionDependencies,
    'stats' | 'backoff' | 'now' | 'onSellerFailure'
  >,
  stale: Set<string>,
) {
  const nodeId = config.pinnedNodeId ? undefined : channelSeller(config);
  let last: SellerFailureCode | undefined;
  const occupied = (answered: boolean) =>
    last === CONTROL_CODES.BUSY ||
    (answered &&
      (last === CONTROL_CODES.STALE ||
        (last === undefined && nodeId !== undefined && stale.has(nodeId))));
  return {
    onSellerFailure: ((failure) => {
      if (failure.nodeId === nodeId) last = failure.code;
      reportSellerFailure(dependencies.onSellerFailure, failure);
    }) satisfies SellerFailureReporter,
    async settle(
      result: SelectionDecision,
      ask: (
        config: BuyerSelectionConfig,
        limit: number,
      ) => Promise<SelectionDecision>,
      pause: (ms: number, signal?: AbortSignal) => Promise<unknown>,
      signal?: AbortSignal,
    ) {
      if (!nodeId || (result.ok && result.winner.candidate.nodeId === nodeId))
        return result;
      const until = performance.now() + CHANNEL_WAIT.limitMs;
      for (const waitMs of CHANNEL_WAIT.pausesMs) {
        if (!occupied(result.ok) || performance.now() + waitMs >= until) break;
        await pause(waitMs, signal);
        if (signal?.aborted) return result;
        last = undefined;
        stale.delete(nodeId);
        const share = Math.ceil((until - performance.now()) / 2);
        const own = await ask(
          { ...config, pinnedNodeId: nodeId, quoteWindowMs: share },
          share,
        );
        if (own.ok) return own;
      }
      if (result.ok && occupied(true) && !signal?.aborted) {
        const { stats, backoff, now = Date.now } = dependencies;
        recordQuote(stats, nodeId, false, 0, now(), backoff);
      }
      return result;
    },
  };
}
