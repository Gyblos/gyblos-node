import type { NetworkCatalog } from '@gyblos/node/catalog-model';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import type { CatalogRoutes } from './catalog-routes';
import {
  BUYER_CATALOG_DIAGNOSTICS,
  CATALOG_ROUTES,
  FREE_BUYER_CODES,
} from './constants';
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

export function readFailures(sink?: DiagnosticSink) {
  const { component, operation, phases, codes } = BUYER_CATALOG_DIAGNOSTICS;
  const diagnostics = createDiagnostics({
    component,
    operation,
    phases: [phases.REFRESH],
    codes: [codes.REFRESH_FAILED],
    sink,
  });
  return () =>
    diagnostics.start().report({
      phase: phases.REFRESH,
      code: codes.REFRESH_FAILED,
      level: DIAGNOSTIC_LEVELS.WARN,
    });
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
  names: () => readonly string[],
  signal: AbortSignal,
  attempt: () => Promise<T>,
): Promise<T> {
  const remedies = [() => catalog?.reread?.(), () => catalog?.look?.(names())];
  for (const remedy of remedies)
    try {
      return await attempt();
    } catch (error) {
      if (
        !catalog ||
        !(error instanceof FreeBuyerError) ||
        error.code !== FREE_BUYER_CODES.MODEL
      )
        throw error;
      await untilAborted(Promise.resolve(remedy()), signal);
    }
  return attempt();
}
