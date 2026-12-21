import { TIMEOUTS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { batchSessionObserver } from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import { outsideRequestTimer } from '@gyblos/runtime/request-timing';

import { BUYER_CHANNEL_OBSERVATION } from './constants';

const SYSTEM_CLOCK = {
  monotonic: () => performance.now(),
  wall: () => Date.now(),
};
type Stamp = { monotonic: number; wall: number };
function within(started: number, now: number, limit: number) {
  const elapsed = now - started;
  return elapsed >= 0 && elapsed < limit;
}
export function openReuseWindow(
  clock: { monotonic: () => number; wall: () => number } = SYSTEM_CLOCK,
) {
  const reads = new Map<
    string,
    { token: number; started: Stamp; open: boolean }
  >();
  const refreshing = new Set<string>();
  let issued = 0;
  const stamp = () => ({ monotonic: clock.monotonic(), wall: clock.wall() });
  const inside = (started: Stamp, limit: number) =>
    within(started.monotonic, clock.monotonic(), limit) &&
    within(started.wall, clock.wall(), limit);
  return {
    fresh(key: string) {
      const read = reads.get(key);
      if (read === undefined || !read.open) return false;
      return inside(read.started, BUYER_CHANNEL_OBSERVATION.staleMs);
    },
    begin(key: string) {
      issued += 1;
      reads.delete(key);
      reads.set(key, { token: issued, started: stamp(), open: false });
      if (reads.size > BATCH_SESSION_DEFAULTS.maxSessions) {
        const oldest = reads.keys().next();
        if (!oldest.done) reads.delete(oldest.value);
      }
      return issued;
    },
    settle(key: string, token: number, open: boolean) {
      if (!open) {
        reads.delete(key);
        return;
      }
      const read = reads.get(key);
      if (read === undefined || read.token !== token) return;
      read.open = true;
    },
    invalidate(key: string) {
      reads.delete(key);
    },
    background(key: string, check: () => Promise<boolean>) {
      const read = reads.get(key);
      if (
        read === undefined ||
        !read.open ||
        refreshing.has(key) ||
        inside(read.started, BUYER_CHANNEL_OBSERVATION.backgroundMs)
      )
        return;
      refreshing.add(key);
      const started = stamp();
      void outsideRequestTimer(check)
        .catch(() => false)
        .then((open) => {
          refreshing.delete(key);
          if (reads.get(key) !== read) return;
          if (open) read.started = started;
          else reads.delete(key);
        });
    },
  };
}
type ReuseObserver = Pick<
  ReturnType<typeof batchSessionObserver>,
  'reused' | 'status'
>;
export async function observeReusing(
  reads: ReturnType<typeof openReuseWindow>,
  key: string,
  observer: ReuseObserver,
  channelId: string,
  signal: AbortSignal,
) {
  if (reads.fresh(key)) {
    const reused = await observer.reused(channelId).catch(() => undefined);
    if (reused !== undefined && reads.fresh(key)) {
      if (reused === SESSION_STATES.OPEN)
        reads.background(
          key,
          async () =>
            (await observer.status(
              channelId,
              AbortSignal.timeout(TIMEOUTS.rpc),
            )) === SESSION_STATES.OPEN,
        );
      return reused;
    }
  }
  const token = reads.begin(key);
  const status = await observer.status(channelId, signal);
  reads.settle(key, token, status === SESSION_STATES.OPEN);
  return status;
}
export async function checkAfterAnswer(
  reads: ReturnType<typeof openReuseWindow>,
  key: string,
  observer: Pick<ReturnType<typeof batchSessionObserver>, 'unchanged'>,
  channelId: string,
  signal: AbortSignal,
) {
  if (!reads.fresh(key)) return;
  const unchanged = await outsideRequestTimer(() =>
    observer.unchanged(channelId, signal),
  ).catch(() => false);
  if (!unchanged) reads.invalidate(key);
}
