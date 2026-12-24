import { FREE_BUYER_CODES } from './constants';
import { FreeBuyerError } from './free-chat';
import { FreeSelectionFailure } from './free-execution';

// No seller could take the request: none was eligible, or none of the free ones serves tools.
const unserved = (error: unknown) =>
  error instanceof FreeSelectionFailure ||
  (error instanceof FreeBuyerError &&
    error.code === FREE_BUYER_CODES.UNAVAILABLE);

// This request's turn, or its abort while it waits: a client that left does not hold a slot until the
// selection ahead of it ends.
function waitTurn(turn: Promise<void>, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void turn.then(() => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) reject(signal.reason);
      else resolve();
    });
  });
}

function nextRelease(
  subscribe: (listener: () => void) => () => void,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const finish = (settle: () => void) => {
      unsubscribe();
      signal.removeEventListener('abort', abort);
      settle();
    };
    const abort = () => finish(() => reject(signal.reason));
    const unsubscribe = subscribe(() => finish(resolve));
    signal.addEventListener('abort', abort, { once: true });
  });
}

export function freeAdmission(limit: number) {
  let active = 0;
  const reserved = new Set<string>();
  const releases = new Set<() => void>();
  // Counts hand-backs, so a release during a selection is not missed by the wait that follows it.
  let handedBack = 0;
  let selecting = 0;
  const subscribe = (listener: () => void) => {
    releases.add(listener);
    return () => releases.delete(listener);
  };
  let turn: Promise<void> = Promise.resolve();
  return {
    enter() {
      if (active >= limit) throw new FreeBuyerError(FREE_BUYER_CODES.BUSY);
      active++;
      let open = true;
      return () => {
        if (open) active--;
        open = false;
      };
    },
    select<Winner extends { nodeId: string }>(
      excluded: ReadonlySet<string>,
      signal: AbortSignal,
      pick: (skip: ReadonlySet<string>) => Promise<Winner>,
      hold?: () => () => void,
    ): Promise<Winner> {
      signal.throwIfAborted();
      // The next selection waits for the ones ahead and for this one, whether it runs or gives up waiting.
      const ahead = turn;
      let finished = () => {};
      turn = ahead.then(
        () =>
          new Promise<void>((resolve) => {
            finished = resolve;
          }),
      );
      const resume = selecting > 0 ? hold?.() : undefined;
      selecting++;
      return waitTurn(ahead, signal)
        .finally(resume)
        .then(async () => {
          for (;;) {
            // Only sellers this request has not ruled out are worth waiting for.
            const busy = [...reserved].some((nodeId) => !excluded.has(nodeId));
            const seen = handedBack;
            try {
              const winner = await pick(new Set([...excluded, ...reserved]));
              reserved.add(winner.nodeId);
              return winner;
            } catch (error) {
              if (!busy || !unserved(error)) throw error;
              // Every seller left serves another of this buyer's requests: wait for one to come back.
              if (handedBack !== seen) continue;
              const resume = hold?.();
              await nextRelease(subscribe, signal).finally(resume);
            }
          }
        })
        .finally(() => {
          selecting--;
          void ahead.then(() => finished());
        });
    },
    done(nodeId: string) {
      if (!reserved.delete(nodeId)) return;
      handedBack++;
      for (const release of [...releases]) release();
    },
  };
}
