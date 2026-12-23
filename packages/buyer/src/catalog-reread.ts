import type { CatalogRoutes } from './catalog-routes';
import { CATALOG_ROUTES, FREE_BUYER_CODES } from './constants';
import { FreeBuyerError } from './free-chat-error';

export function untilAborted<T>(
  work: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    void work.then(resolve, reject);
    if (signal.aborted) reject(signal.reason);
    else
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      });
  });
}

export function sharedReads<T>(refresh: () => Promise<T>, now: () => number) {
  let pending: Promise<T> | undefined;
  let rereadAt = 0;
  let spent = false;
  const read = () => {
    if (pending) return pending;
    spent = false;
    pending = refresh().finally(() => {
      pending = undefined;
      rereadAt = now() + CATALOG_ROUTES.rereadMs;
    });
    return pending;
  };
  return {
    read,
    async reread() {
      if (!pending && (spent || now() < rereadAt)) return;
      const extra = !pending;
      const reading = read();
      spent = extra;
      await reading;
    },
  };
}

export async function withReread<T>(
  catalog: CatalogRoutes | undefined,
  signal: AbortSignal,
  attempt: () => Promise<T>,
): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (
      !catalog?.reread ||
      !(error instanceof FreeBuyerError) ||
      error.code !== FREE_BUYER_CODES.MODEL
    )
      throw error;
    await untilAborted(catalog.reread(), signal);
    return attempt();
  }
}
