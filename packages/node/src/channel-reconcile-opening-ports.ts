import type { BatchBuyerPool } from '@gyblos/payments-upto/batch-session';

import { bounded } from './operation';

export function poolResolver(
  load: () => Promise<BatchBuyerPool>,
  resolving: (id: string, task: Promise<boolean>) => Promise<boolean>,
) {
  return async (
    id: string,
    channelId: string | undefined,
    requestId: string | null,
    signal: AbortSignal,
  ) => {
    signal.throwIfAborted();
    const pool = await bounded(load(), signal);
    signal.throwIfAborted();
    return resolving(
      id,
      pool.resolve(id, undefined, channelId, requestId, signal),
    );
  };
}

export function withOpeningPorts<Pool extends object>(
  managers: ReadonlyMap<
    string,
    {
      releaseConnection(): void;
      releaseHeldOpening(signal: AbortSignal): Promise<boolean>;
      checkHeldOpening(
        signal: AbortSignal,
        requested: () => Promise<boolean>,
      ): Promise<boolean>;
    }
  >,
  load: () => Promise<Pick<BatchBuyerPool, 'list'>>,
  resolve: (
    id: string,
    channelId: string,
    requestId: string | null,
    signal: AbortSignal,
  ) => Promise<boolean>,
  base: Pool,
) {
  return {
    ...base,
    resolveOpening: resolve,
    releaseConnection: (id: string) => managers.get(id)?.releaseConnection(),
    releaseHeldOpening: async (id: string, signal: AbortSignal) =>
      (await managers.get(id)?.releaseHeldOpening(signal)) === true,
    checkHeldOpening: async (id: string, signal: AbortSignal) =>
      (await managers.get(id)?.checkHeldOpening(signal, async () => {
        const row = (await (await load()).list()).find(
          (entry) => entry.terms.sellerNodeId === id,
        );
        return !row || row.requestId !== null || row.uncertain;
      })) === true,
  };
}
