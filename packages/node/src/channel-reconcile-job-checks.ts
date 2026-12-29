import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

import { trackOperation } from './operation';

export function createExpiries() {
  const expiring = new Map<
    string,
    { resolutions: Set<Promise<unknown>>; ended: Promise<void> }
  >();
  const pending = new Set<Promise<unknown>>();
  let started = 0;
  return {
    overlap() {
      const running = pending.size > 0;
      const before = started;
      return () => running || started !== before;
    },
    has: (id: string) => expiring.has(id),
    ended: async (id: string) => expiring.get(id)?.ended,
    resolving(id: string, operation: Promise<boolean>) {
      const current = expiring.get(id);
      return current
        ? trackOperation(current.resolutions, operation)
        : operation;
    },
    async run(id: string, run: () => Promise<void>) {
      if (expiring.has(id)) return;
      started++;
      const resolutions = new Set<Promise<unknown>>();
      const task = trackOperation(
        pending,
        Promise.resolve()
          .then(run)
          .finally(async () => {
            while (resolutions.size) await Promise.allSettled(resolutions);
            expiring.delete(id);
          }),
      );
      const ended = task.catch(() => undefined);
      expiring.set(id, { resolutions, ended });
      await task;
    },
    async settled() {
      while (pending.size) await Promise.allSettled([...pending]);
    },
  };
}

export function createReleases() {
  const pending = new Set<Promise<unknown>>();
  const unsettled = new Map<string, number>();
  const kept = new Map<string, NodeJS.Timeout>();
  const take = (sellerNodeId: string) => {
    clearTimeout(kept.get(sellerNodeId));
    kept.delete(sellerNodeId);
  };
  return {
    keep(sellerNodeId: string, drop: () => void) {
      take(sellerNodeId);
      const expire = () => {
        kept.delete(sellerNodeId);
        drop();
      };
      kept.set(
        sellerNodeId,
        setTimeout(expire, BATCH_SESSION_DEFAULTS.freedDepositMs).unref(),
      );
    },
    keeps: (sellerNodeId: string) => kept.has(sellerNodeId),
    keepsOther: (sellerNodeId: string) =>
      [...kept.keys()].some((id) => id !== sellerNodeId),
    take,
    unsettledSince: (channelId: string, askedAt: number) =>
      askedAt <= (unsettled.get(channelId) ?? -Infinity),
    closed(channelId: string, settled: boolean) {
      if (settled) unsettled.delete(channelId);
      else unsettled.set(channelId, performance.now());
    },
    overlap() {
      const running = pending.size > 0;
      return () => running || pending.size > 0;
    },
    run: (release: () => Promise<void>) => trackOperation(pending, release()),
    ended: () => Promise.allSettled([...pending]),
  };
}
