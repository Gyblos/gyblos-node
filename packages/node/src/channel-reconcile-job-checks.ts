import {
  createFreedDeposits,
  createIdleCloses,
} from './channel-reconcile-job-freed';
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

export function createReleases(reserved: ReadonlyMap<string, bigint>) {
  const pending = new Set<Promise<unknown>>();
  const unsettled = new Map<string, number>();
  const tried = { all: 0, own: new Map<string, number>() };
  const freed = createFreedDeposits(reserved);
  return {
    freed,
    closes: createIdleCloses(),
    unsettledSince: (channelId: string, askedAt: number) =>
      askedAt <= (unsettled.get(channelId) ?? -Infinity),
    closed(channelId: string, settled: boolean, sellerNodeId: string) {
      tried.all++;
      tried.own.set(sellerNodeId, (tried.own.get(sellerNodeId) ?? 0) + 1);
      if (settled) unsettled.delete(channelId);
      else unsettled.set(channelId, performance.now());
    },
    overlap(sellerNodeId: string) {
      const now = () =>
        pending.size > 0 || freed.elsewhere(sellerNodeId).length > 0;
      const others = () => tried.all - (tried.own.get(sellerNodeId) ?? 0);
      const running = now();
      const before = others();
      return () => running || others() !== before || now();
    },
    run: (release: () => Promise<void>) => trackOperation(pending, release()),
    ended: (sellerNodeId: string) =>
      Promise.allSettled([
        ...pending,
        ...freed.elsewhere(sellerNodeId).map(({ dropped }) => dropped),
      ]),
  };
}
