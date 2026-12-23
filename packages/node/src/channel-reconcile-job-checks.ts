import { trackOperation } from './operation';

export function createExpiries() {
  const expiring = new Map<
    string,
    { resolutions: Set<Promise<unknown>>; ended: Promise<void> }
  >();
  const pending = new Set<Promise<unknown>>();
  const releases = new Set<Promise<unknown>>();
  let started = 0;
  return {
    overlap() {
      const running = pending.size > 0;
      const before = started;
      return () => running || started !== before || releases.size > 0;
    },
    releasing: (release: () => Promise<void>) =>
      trackOperation(releases, release()),
    async overlapped() {
      while (pending.size || releases.size)
        await Promise.allSettled([...pending, ...releases]);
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
