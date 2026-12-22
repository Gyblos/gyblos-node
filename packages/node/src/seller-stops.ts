import { canonicalJson } from '@gyblos/protocol';
import {
  BATCH_METHODS,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import type { SessionStopTarget } from '@gyblos/protocol/session-stop';

const keyOf = (peer: string, { channelId, requestId }: SessionStopTarget) =>
  canonicalJson([peer, channelId, requestId]);

export function createSellerStops() {
  const running = new Map<string, AbortController>();
  return {
    stop(target: SessionStopTarget, peer: string) {
      const current = running.get(keyOf(peer, target));
      current?.abort();
      return current !== undefined;
    },
    async run<T>(
      request: BatchChannelRequest,
      peer: string,
      work: (halt?: AbortSignal) => Promise<T>,
    ) {
      if (request.method !== BATCH_METHODS.EXECUTE) return work();
      const key = keyOf(peer, request.params);
      const controller = new AbortController();
      running.set(key, controller);
      try {
        return await work(controller.signal);
      } finally {
        running.delete(key);
      }
    },
  };
}
