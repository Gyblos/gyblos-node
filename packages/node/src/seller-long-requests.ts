import { SELLER_LONG_REQUESTS } from '@gyblos/config/batch-session';
import {
  BATCH_METHODS,
  batchFail,
  requiresAgentLimits,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

interface Cut {
  at: number;
  ms: number;
}

export function isLongRequest(request: BatchChannelRequest) {
  if (request.method === BATCH_METHODS.PREPARE)
    return request.params.agentLimits === true;
  return (
    request.method === BATCH_METHODS.EXECUTE &&
    requiresAgentLimits(request.params.input)
  );
}

export function createLongRequestGate(enabled: boolean, now: () => number) {
  const cuts = new Map<string, Cut[]>();
  const prune = () => {
    const since = now() - SELLER_LONG_REQUESTS.windowMs;
    for (const [peer, list] of cuts) {
      const kept = list.filter((cut) => cut.at > since);
      if (kept.length) cuts.set(peer, kept);
      else cuts.delete(peer);
    }
  };
  const record = (peer: string, started: number) => {
    prune();
    if (!cuts.has(peer) && cuts.size >= SELLER_LONG_REQUESTS.maxBuyers) return;
    const at = now();
    cuts.set(
      peer,
      [...(cuts.get(peer) ?? []), { at, ms: Math.max(0, at - started) }].slice(
        -SELLER_LONG_REQUESTS.maxCuts,
      ),
    );
  };
  return {
    admit(request: BatchChannelRequest, peer: string) {
      if (!isLongRequest(request)) return undefined;
      if (!enabled) return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
      prune();
      const unpaid = (cuts.get(peer) ?? []).reduce(
        (total, cut) => total + cut.ms,
        0,
      );
      if (unpaid >= SELLER_LONG_REQUESTS.unpaidBudgetMs)
        return batchFail(SESSION_CODES.LIMIT);
      if (request.method !== BATCH_METHODS.EXECUTE) return undefined;
      const started = now();
      return () => record(peer, started);
    },
  };
}
