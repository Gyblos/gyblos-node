import { SELLER_LONG_REQUESTS } from '@gyblos/config/batch-session';
import {
  BATCH_METHODS,
  batchFail,
  requiresAgentLimits,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { inferenceAllowsToolCalls } from '@gyblos/protocol/inference';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import type { LiveSellerOffer } from './seller-offer-set';

const SELLER_FAULTS: readonly string[] = [
  PAID_EXECUTION_CODES.ENGINE,
  PAID_EXECUTION_CODES.TIMEOUT,
  PAID_EXECUTION_CODES.INTERNAL,
  SESSION_CODES.UNAVAILABLE,
  SESSION_CODES.BUSY,
];

interface Cut {
  at: number;
  ms: number;
}
interface PendingCut {
  cut: Cut;
  requestId: string;
  channelId: string;
}

export function isLongRequest(request: BatchChannelRequest) {
  if (request.method === BATCH_METHODS.PREPARE)
    return request.params.agentLimits === true;
  return (
    request.method === BATCH_METHODS.EXECUTE &&
    requiresAgentLimits(request.params.input)
  );
}

export function requireBlocksForLongRequest(
  request: BatchChannelRequest,
  live: Pick<LiveSellerOffer, 'meter'>,
  blockMode: boolean,
) {
  if (
    !blockMode &&
    live.meter.stablePrefix &&
    request.method === BATCH_METHODS.EXECUTE &&
    isLongRequest(request) &&
    !inferenceAllowsToolCalls(request.params.input)
  )
    return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
}

export function createLongRequestBudget(enabled: boolean, now: () => number) {
  const cuts = new Map<string, Cut[]>();
  const unapproved = new Map<string, PendingCut>();
  const forget = (peer: string) => {
    cuts.delete(peer);
    unapproved.delete(peer);
  };
  const prune = () => {
    const since = now() - SELLER_LONG_REQUESTS.windowMs;
    for (const [peer, list] of cuts) {
      const kept = list.filter((cut) => cut.at > since);
      if (kept.length) cuts.set(peer, kept);
      else forget(peer);
    }
  };
  const evictStalest = () => {
    let stalest: [string, number] | undefined;
    for (const [peer, list] of cuts) {
      const last = list.at(-1)?.at ?? 0;
      if (!stalest || last < stalest[1]) stalest = [peer, last];
    }
    if (stalest) forget(stalest[0]);
  };
  const record = (peer: string, started: number) => {
    prune();
    if (!cuts.has(peer) && cuts.size >= SELLER_LONG_REQUESTS.maxBuyers)
      evictStalest();
    const at = now();
    const ms = Math.max(
      at - started,
      SELLER_LONG_REQUESTS.unpaidBudgetMs / SELLER_LONG_REQUESTS.maxCuts,
    );
    const cut = { at, ms };
    cuts.set(
      peer,
      [...(cuts.get(peer) ?? []), cut].slice(-SELLER_LONG_REQUESTS.maxCuts),
    );
    return cut;
  };
  return {
    admit(request: BatchChannelRequest, peer: string) {
      const long = isLongRequest(request);
      const wholeTool =
        request.method === BATCH_METHODS.EXECUTE &&
        inferenceAllowsToolCalls(request.params.input);
      if (!long && !wholeTool) return undefined;
      if (long && !enabled) return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
      prune();
      const unpaid = (cuts.get(peer) ?? []).reduce(
        (total, cut) => total + cut.ms,
        0,
      );
      if (unpaid >= SELLER_LONG_REQUESTS.unpaidBudgetMs)
        return batchFail(SESSION_CODES.LIMIT);
      if (request.method !== BATCH_METHODS.EXECUTE) return undefined;
      const started = now();
      return {
        failed(code: string, published = false) {
          if (published || !SELLER_FAULTS.includes(code)) record(peer, started);
        },
        unpaid() {
          unapproved.set(peer, {
            cut: record(peer, started),
            requestId: request.params.requestId,
            channelId: request.params.channelId,
          });
        },
      };
    },
    approved(peer: string, requestId: string, channelId: string) {
      const cut = unapproved.get(peer);
      if (!cut || cut.requestId !== requestId || cut.channelId !== channelId)
        return;
      unapproved.delete(peer);
      const kept = (cuts.get(peer) ?? []).filter((entry) => entry !== cut.cut);
      if (kept.length) cuts.set(peer, kept);
      else cuts.delete(peer);
    },
  };
}
