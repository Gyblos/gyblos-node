import { bounded } from '@gyblos/node/operation';

import type { busyWait, WaitNotices } from './busy-wait';
import { ENGINE_FAILURE } from './requote-constants';

export function engineRests(
  { pauses, saw }: Pick<ReturnType<typeof busyWait>, 'pauses' | 'saw'>,
  leave?: WaitNotices['rest'],
  priceMs: number = ENGINE_FAILURE.PRICE_MS,
) {
  const pausesMs = Object.values(ENGINE_FAILURE.PAUSES_MS);
  let due = 0;
  let askedAt = 0;
  return async (nodeId: string, signal: AbortSignal, unpriced: boolean) => {
    if (unpriced && saw(nodeId, askedAt)) return signal;
    const pauseMs = pausesMs.shift();
    if (pauseMs === undefined) return undefined;
    const now = pauses.now();
    const lateMs = unpriced ? now - due : 0;
    const leftMs = Math.max(0, pauseMs - lateMs);
    due = now - lateMs + pauseMs;
    if (!pauses.leaves(leftMs)) return undefined;
    leave?.(new Set([nodeId]));
    await pauses.rest(leftMs, signal);
    askedAt = pauses.now();
    return AbortSignal.any([signal, AbortSignal.timeout(priceMs)]);
  };
}

export const limitedSelect =
  <Excluded, Route, Winner>(
    select: (
      excluded: Excluded,
      limit: AbortSignal,
      route: Route,
    ) => Promise<Winner>,
    signal: AbortSignal,
  ) =>
  (excluded: Excluded, limit: AbortSignal, route: Route) => {
    const winner = select(excluded, limit, route);
    return limit === signal ? winner : bounded(winner, limit);
  };
