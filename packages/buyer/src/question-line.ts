export const QUESTION_LINE = {
  maxHeld: 32,
  maxHeldPerKey: 16,
  waitMs: 600_000,
} as const;

export interface WaitAllowance {
  left(): number;
  spend(ms: number): void;
}
type Key = string | undefined;

function fairTurns(parallel: number) {
  let running = 0;
  const waiting = new Map<Key, Set<() => void>>();
  const leave = (key: Key, resume: () => void) => {
    const line = waiting.get(key);
    line?.delete(resume);
    if (line?.size === 0) waiting.delete(key);
  };
  const join = (key: Key, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const resume = () => {
        signal.removeEventListener('abort', abort);
        resolve();
      };
      const abort = () => {
        leave(key, resume);
        reject(signal.reason);
      };
      const line = waiting.get(key) ?? new Set();
      waiting.set(key, line.add(resume));
      signal.addEventListener('abort', abort, { once: true });
    });
  const pass = () => {
    for (const [key, line] of waiting)
      for (const resume of line) {
        waiting.delete(key);
        line.delete(resume);
        if (line.size) waiting.set(key, line);
        return resume();
      }
    running--;
  };
  return async <T>(key: Key, signal: AbortSignal, run: () => Promise<T>) => {
    signal.throwIfAborted();
    if (running >= parallel) await join(key, signal);
    else running++;
    try {
      signal.throwIfAborted();
      return await run();
    } finally {
      pass();
    }
  };
}

export function questionLine(parallel: number) {
  const turns = fairTurns(parallel);
  const held = new Map<Key, number>();
  let all = 0;
  return {
    of: (key: Key) => ({
      full: () =>
        all >= QUESTION_LINE.maxHeld ||
        (held.get(key) ?? 0) >= QUESTION_LINE.maxHeldPerKey,
      hold() {
        all++;
        held.set(key, (held.get(key) ?? 0) + 1);
        return () => {
          all--;
          const left = held.get(key)! - 1;
          if (left) held.set(key, left);
          else held.delete(key);
        };
      },
      schedule: <T>(signal: AbortSignal, run: () => Promise<T>) =>
        turns(key, signal, run),
    }),
  };
}
export type QuestionPlace = ReturnType<ReturnType<typeof questionLine>['of']>;
