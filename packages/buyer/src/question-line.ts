import { BUYER_LIMITS } from '@gyblos/config';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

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

function fairTurns(parallel: () => number) {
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
  const next = () => {
    for (const [key, line] of waiting)
      for (const resume of line) {
        waiting.delete(key);
        line.delete(resume);
        if (line.size) waiting.set(key, line);
        running++;
        return resume();
      }
  };
  const drain = () => {
    const limit = parallel();
    while (waiting.size && running < limit) next();
    return limit;
  };
  const schedule = async <T>(
    key: Key,
    signal: AbortSignal,
    run: () => Promise<T>,
  ) => {
    signal.throwIfAborted();
    const limit = drain();
    if (running >= limit) await join(key, signal);
    else running++;
    try {
      signal.throwIfAborted();
      return await run();
    } finally {
      running--;
      drain();
    }
  };
  return { schedule, refresh: drain };
}

export function questionLine(
  parallel: number = BUYER_LIMITS.maxConcurrent,
  windowSize?: () => number,
) {
  const width = () => {
    const requested = windowSize?.() ?? 1;
    return Number.isSafeInteger(requested) &&
      requested > 0 &&
      requested <= SESSION_BLOCKS.maxWindow
      ? requested
      : 1;
  };
  const turns = fairTurns(() => Math.max(parallel, width()));
  const held = new Map<Key, { count: number; bytes: number }>();
  let all = 0;
  let bytes = 0;
  return {
    of: (key: Key, declared?: number) => {
      const size =
        Number.isSafeInteger(declared) &&
        declared !== undefined &&
        declared >= 0
          ? declared
          : BATCH_CHANNEL.requestBytes;
      return {
        refresh: turns.refresh,
        full: () => {
          const current = held.get(key);
          const perKey = Math.max(QUESTION_LINE.maxHeldPerKey, width());
          return (
            all >=
              QUESTION_LINE.maxHeld + perKey - QUESTION_LINE.maxHeldPerKey ||
            (current?.count ?? 0) >= perKey ||
            bytes + size > QUESTION_LINE.maxHeld * BATCH_CHANNEL.requestBytes ||
            (current?.bytes ?? 0) + size >
              QUESTION_LINE.maxHeldPerKey * BATCH_CHANNEL.requestBytes
          );
        },
        hold() {
          const current = held.get(key) ?? { count: 0, bytes: 0 };
          current.count++;
          current.bytes += size;
          held.set(key, current);
          all++;
          bytes += size;
          return () => {
            all--;
            bytes -= size;
            current.count--;
            current.bytes -= size;
            if (!current.count) held.delete(key);
          };
        },
        schedule: <T>(signal: AbortSignal, run: () => Promise<T>) =>
          turns.schedule(key, signal, run),
      };
    },
  };
}
export type QuestionPlace = ReturnType<ReturnType<typeof questionLine>['of']>;
