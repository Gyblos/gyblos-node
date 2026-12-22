import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { outsideRequestTimer } from '@gyblos/runtime/request-timing';

import type { openReuseWindow } from './channel-reuse';
import { BUYER_CHANNEL_OBSERVATION } from './constants';

type Window = ReturnType<typeof openReuseWindow>;
type Check = (signal: AbortSignal) => Promise<bigint | undefined>;
interface Recent {
  used: ReturnType<Window['stamp']>;
  check: Check;
  timer?: ReturnType<typeof setTimeout>;
}

export function refreshIn(reads: Window, key: string) {
  const read = reads.current(key);
  return read && BUYER_CHANNEL_OBSERVATION.refreshMs - reads.age(read.started);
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
  if (slot === undefined) reads.invalidate(key);
  else if (
    reads.current(key) === read &&
    read.slot !== undefined &&
    slot > read.slot &&
    started.monotonic > read.started.monotonic
  ) {
    read.slot = slot;
    read.started = started;
  }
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
  function schedule(key: string, recent: Recent) {
    if (channels.get(key) !== recent) return;
    const wait = due(key, recent);
    if (wait === undefined) {
      drop(key);
      return;
    }
    recent.timer = setTimeout(() => void run(key, recent), Math.max(0, wait));
    recent.timer.unref();
  }
  async function run(key: string, recent: Recent) {
    if ((due(key, recent) ?? 1) <= 0) {
      await extend(reads, key, () => recent.check(closing.signal));
      if (channels.get(key) === recent && (due(key, recent) ?? 0) <= 0)
        drop(key);
    }
    schedule(key, recent);
  }
  return {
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
