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
const SLOT_ALLOWANCE_MS = 440;
export type Stamp = { monotonic: number; wall: number };
interface OpenRead {
  token: number;
  started: Stamp;
  full: Stamp;
  open: boolean;
  seen?: { slot: bigint; at: Stamp };
}
function within(started: number, now: number, limit: number) {
  const elapsed = now - started;
  return elapsed >= 0 && elapsed < limit;
}
function seenAt(prior: OpenRead['seen'], slot: bigint, started: Stamp) {
  if (!prior) return started;
  const later = Number(slot - prior.slot) * SLOT_ALLOWANCE_MS;
  return {
    monotonic: Math.min(started.monotonic, prior.at.monotonic + later),
    wall: Math.min(started.wall, prior.at.wall + later),
  };
}
export function openReuseWindow(
  clock: { monotonic: () => number; wall: () => number } = SYSTEM_CLOCK,
) {
  const reads = new Map<string, OpenRead>();
  const refreshing = new Set<string>();
  let issued = 0;
  const stamp = () => ({ monotonic: clock.monotonic(), wall: clock.wall() });
  const inside = (started: Stamp, limit: number) =>
    within(started.monotonic, clock.monotonic(), limit) &&
    within(started.wall, clock.wall(), limit);
  const current = (key: string) => {
    const read = reads.get(key);
    return read?.open && inside(read.started, BUYER_CHANNEL_OBSERVATION.staleMs)
      ? read
      : undefined;
  };
  return {
    stamp,
    inside,
    current,
    fresh: (key: string) => current(key) !== undefined,
    outlasted(key: string) {
      const read = reads.get(key);
      return (
        read?.open === true &&
        !inside(read.started, BUYER_CHANNEL_OBSERVATION.refreshMs)
      );
    },
    seen(key: string, slot: bigint, started: Stamp) {
      const read = reads.get(key);
      if (!read || (read.seen && slot <= read.seen.slot)) return undefined;
      const known = read.seen !== undefined;
      read.seen = { slot, at: seenAt(read.seen, slot, started) };
      return known ? read.seen.at : undefined;
    },
    begin(key: string) {
      issued += 1;
      reads.delete(key);
      const started = stamp();
      reads.set(key, { token: issued, started, full: started, open: false });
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
    invalidate: (key: string) => void reads.delete(key),
    clear: () => reads.clear(),
    async background(key: string, check: () => Promise<boolean>) {
      const read = reads.get(key);
      if (
        read === undefined ||
        !read.open ||
        refreshing.has(key) ||
        inside(read.full, BUYER_CHANNEL_OBSERVATION.backgroundMs)
      )
        return;
      refreshing.add(key);
      const started = stamp();
      const open = await outsideRequestTimer(check).catch(() => false);
      refreshing.delete(key);
      if (reads.get(key) !== read) return;
      if (open) {
        read.started = started;
        read.full = started;
      } else reads.delete(key);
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
        void reads.background(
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
  const started = reads.stamp();
  const slot = await outsideRequestTimer(() =>
    observer.unchanged(channelId, signal),
  ).catch(() => undefined);
  if (slot === undefined) reads.invalidate(key);
  else reads.seen(key, slot, started);
}
