import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { outsideRequestTimer } from '@gyblos/runtime/request-timing';

import type { openReuseWindow } from './channel-reuse';
import { BUYER_CHANNEL_OBSERVATION } from './constants';

const TRIES_PER_REFRESH = 4;
type Window = ReturnType<typeof openReuseWindow>;
type Check = (signal: AbortSignal) => Promise<bigint | undefined>;
interface Recent {
  used: ReturnType<Window['stamp']>;
  check: Check;
  timer?: ReturnType<typeof setTimeout>;
}

function refreshIn(reads: Window, key: string) {
  const read = reads.current(key);
  if (!read) return undefined;
  const now = reads.stamp();
  const age = Math.max(
    now.monotonic - read.started.monotonic,
    now.wall - read.started.wall,
  );
  return BUYER_CHANNEL_OBSERVATION.refreshMs - age;
}

async function extend(
  reads: Window,
  key: string,
  check: () => Promise<bigint | undefined>,
) {
  const read = reads.current(key);
  if (!read) return;
  const started = reads.stamp();
  const slot = await check().catch(() => undefined);
  if (slot === undefined) {
    reads.invalidate(key);
    return;
  }
  if (reads.current(key) !== read) return;
  const at = reads.seen(key, slot, started);
  if (at && at.monotonic > read.started.monotonic) read.started = at;
}

export function createChannelRefresh(reads: Window) {
  const channels = new Map<string, Recent>();
  const closing = new AbortController();
  const drop = (key: string) => {
    clearTimeout(channels.get(key)?.timer);
    channels.delete(key);
  };
  const due = (key: string, recent: Recent) =>
    reads.inside(recent.used, BUYER_CHANNEL_OBSERVATION.idleMs)
      ? refreshIn(reads, key)
      : undefined;
  function schedule(key: string, recent: Recent, least = 0) {
    if (channels.get(key) !== recent) return;
    const wait = due(key, recent);
    if (wait === undefined) {
      drop(key);
      return;
    }
    recent.timer = setTimeout(
      () => void run(key, recent).catch(() => reads.invalidate(key)),
      Math.max(least, wait),
    );
    recent.timer.unref();
  }
  async function run(key: string, recent: Recent) {
    if ((due(key, recent) ?? 1) > 0) {
      schedule(key, recent);
      return;
    }
    await extend(reads, key, () => recent.check(closing.signal));
    schedule(
      key,
      recent,
      BUYER_CHANNEL_OBSERVATION.refreshMs / TRIES_PER_REFRESH,
    );
  }
  return {
    closing: closing.signal,
    used(key: string, check: Check) {
      if (closing.signal.aborted) return;
      drop(key);
      const recent = { used: reads.stamp(), check };
      channels.set(key, recent);
      for (const oldest of channels.keys()) {
        if (channels.size <= BATCH_SESSION_DEFAULTS.maxSessions) break;
        drop(oldest);
      }
      outsideRequestTimer(() => schedule(key, recent));
    },
    close() {
      closing.abort();
      for (const key of [...channels.keys()]) drop(key);
    },
  };
}
