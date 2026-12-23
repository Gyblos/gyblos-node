import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

// Rejects with the signal's reason once it aborts; the operation may still finish in the background.
export function bounded<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    // Its own outcome no longer matters, but must not surface as an unhandled rejection.
    operation.catch(() => {});
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    operation
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}
export async function disposeWhenReady<T extends { dispose(): Promise<void> }>(
  resource: Promise<T> | undefined,
) {
  const ready = await Promise.race([resource, undefined]).catch(
    () => undefined,
  );
  if (!ready)
    void resource?.then((late) => late.dispose()).catch(() => undefined);
  await ready?.dispose();
}

export function busyPause(signal: AbortSignal) {
  let waitMs: number = BATCH_SESSION_DEFAULTS.busyResendMs;
  return async () => {
    await delay(waitMs, undefined, { signal });
    waitMs = Math.min(waitMs * 2, BATCH_SESSION_DEFAULTS.busyResendMaxMs);
  };
}

export function trackOperation<T>(
  pending: Set<Promise<unknown>>,
  operation: Promise<T>,
) {
  pending.add(operation);
  void operation.then(
    () => pending.delete(operation),
    () => pending.delete(operation),
  );
  return operation;
}
