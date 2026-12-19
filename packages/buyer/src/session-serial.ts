export function executionSlots(limit: number) {
  let active = 0;
  const waiting = new Set<() => void>();
  return async <T>(
    signal: AbortSignal,
    run: (waited: boolean) => Promise<T>,
  ) => {
    signal.throwIfAborted();
    const waited = active >= limit;
    if (waited) {
      await new Promise<void>((resolve, reject) => {
        const resume = () => {
          waiting.delete(resume);
          signal.removeEventListener('abort', abort);
          resolve();
        };
        const abort = () => {
          waiting.delete(resume);
          reject(signal.reason);
        };
        waiting.add(resume);
        signal.addEventListener('abort', abort, { once: true });
      });
    } else active++;
    try {
      signal.throwIfAborted();
      return await run(waited);
    } finally {
      const next = waiting.values().next().value;
      if (next) next();
      else active--;
    }
  };
}
