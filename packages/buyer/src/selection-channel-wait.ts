import { CONTROL_CODES } from '@gyblos/protocol/constants';

import { BUYER_SELECTION } from './constants';
import type {
  SelectionDecision,
  VerifiedSelectionDependencies,
} from './selection';
import type { SnapshotCache } from './selection-cache';
import type { BuyerSelectionConfig } from './selection-config';
import { channelSeller } from './selection-question';
import {
  reportSellerFailure,
  type SellerFailureCode,
  type SellerFailureReporter,
} from './seller-failures';

const CHANNEL_WAIT = {
  limitMs: 6_000,
  leastMs: 1_000,
  pausesMs: BUYER_SELECTION.renewalWaitsMs.filter(
    (waitMs) => waitMs < BUYER_SELECTION.windowMs,
  ),
} as const;

const waited = new WeakMap<SnapshotCache, { nodeId: string; until: number }>();

export function channelWait(
  config: BuyerSelectionConfig,
  dependencies: Pick<
    VerifiedSelectionDependencies,
    'stats' | 'snapshots' | 'now' | 'onSellerFailure'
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
      const { stats, snapshots, now = Date.now } = dependencies;
      const tired = snapshots && waited.get(snapshots);
      if (result.ok && tired?.nodeId === nodeId && now() < tired.until)
        return result;
      const before = stats.get(nodeId);
      const until = performance.now() + CHANNEL_WAIT.limitMs;
      for (const waitMs of CHANNEL_WAIT.pausesMs) {
        if (!occupied(result.ok) || performance.now() + waitMs >= until) break;
        await pause(waitMs, signal);
        if (signal?.aborted) return result;
        const share = Math.floor((until - performance.now()) / 2);
        if (share < CHANNEL_WAIT.leastMs) break;
        last = undefined;
        stale.delete(nodeId);
        const own = await ask(
          { ...config, pinnedNodeId: nodeId, quoteWindowMs: share },
          share,
        );
        if (own.ok) return own;
      }
      if (signal?.aborted) return result;
      if (before) stats.set(nodeId, before);
      else stats.delete(nodeId);
      if (result.ok && snapshots && occupied(true))
        waited.set(snapshots, {
          nodeId,
          until: now() + BUYER_SELECTION.cooldownMs,
        });
      return result;
    },
  };
}
