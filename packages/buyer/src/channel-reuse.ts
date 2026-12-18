import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { batchSessionObserver } from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { BUYER_CHANNEL_OBSERVATION } from './constants';

const SYSTEM_CLOCK = {
  monotonic: () => performance.now(),
  wall: () => Date.now(),
};
function withinReuseWindow(started: number, now: number) {
  const elapsed = now - started;
  return elapsed >= 0 && elapsed < BUYER_CHANNEL_OBSERVATION.openReuseMs;
}
export function openReuseWindow(
  clock: { monotonic: () => number; wall: () => number } = SYSTEM_CLOCK,
) {
  const reads = new Map<
    string,
    {
      token: number;
      started: { monotonic: number; wall: number };
      open: boolean;
    }
  >();
  let issued = 0;
  const stamp = () => ({ monotonic: clock.monotonic(), wall: clock.wall() });
  return {
    fresh(key: string) {
      const read = reads.get(key);
      if (read === undefined || !read.open) return false;
      return (
        withinReuseWindow(read.started.monotonic, clock.monotonic()) &&
        withinReuseWindow(read.started.wall, clock.wall())
      );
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
  };
}
export async function observeReusing(
  reads: ReturnType<typeof openReuseWindow>,
  key: string,
  observer: Pick<ReturnType<typeof batchSessionObserver>, 'reused' | 'status'>,
  channelId: string,
  signal: AbortSignal,
) {
  if (reads.fresh(key)) {
    const reused = await observer.reused(channelId).catch(() => undefined);
    if (reused !== undefined && reads.fresh(key)) return reused;
  }
  const token = reads.begin(key);
  const status = await observer.status(channelId, signal);
  reads.settle(key, token, status === SESSION_STATES.OPEN);
  return status;
}
