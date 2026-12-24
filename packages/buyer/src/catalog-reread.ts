import type { NetworkCatalog } from '@gyblos/node/catalog-model';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import type { CatalogRoutes } from './catalog-routes';
import { CATALOG_ROUTES, FREE_BUYER_CODES } from './constants';
import { FreeBuyerError } from './free-chat-error';

export interface CatalogReading {
  read: (
    signal: AbortSignal,
    onReadFailure: (model: string) => void,
    named: Set<string>,
  ) => Promise<NetworkCatalog>;
  now: () => number;
  maxTokens: number;
  paid?: boolean;
  readMs?: number;
  diagnostics?: DiagnosticSink;
}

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

export function usualReadAt(readAt: number, extra: boolean, due = 0) {
  return extra
    ? Math.max(due, readAt + CATALOG_ROUTES.rereadMs)
    : readAt + CATALOG_ROUTES.refreshMs;
}

export function sharedReads<T>(
  refresh: (extra: boolean) => Promise<T>,
  now: () => number,
) {
  let pending: Promise<T> | undefined;
  let rereadAt = 0;
  let spent = false;
  const start = (extra: boolean) => {
    spent = extra;
    pending = refresh(extra).finally(() => {
      pending = undefined;
      rereadAt = now() + CATALOG_ROUTES.rereadMs;
    });
    return pending;
  };
  return {
    read: () => pending ?? start(false),
    async reread() {
      if (pending) await pending;
      else if (!spent && now() >= rereadAt) await start(true);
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
