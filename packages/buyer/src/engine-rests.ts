import type { SellerPauses, WaitNotices } from './busy-wait';
import { ENGINE_FAILURE_PAUSES_MS } from './requote-constants';

export function engineRests(
  waits: SellerPauses,
  leave: WaitNotices['rest'],
): (
  nodeId: string,
  signal: AbortSignal,
  unpriced?: boolean,
) => Promise<boolean> {
  const pausesMs = Object.values(ENGINE_FAILURE_PAUSES_MS);
  let restedAt = 0;
  return async (nodeId, signal, unpriced = false) => {
    let spentMs = unpriced ? waits.now() - restedAt : 0;
    let pauseMs = pausesMs.shift();
    while (pauseMs !== undefined && pausesMs.length && spentMs >= pauseMs) {
      spentMs -= pauseMs;
      pauseMs = pausesMs.shift();
    }
    if (pauseMs === undefined) return false;
    const leftMs = Math.max(0, pauseMs - spentMs);
    if (!waits.leaves(leftMs)) return false;
    leave?.(new Set([nodeId]));
    await waits.rest(leftMs, signal);
    restedAt = waits.now();
    return true;
  };
}
