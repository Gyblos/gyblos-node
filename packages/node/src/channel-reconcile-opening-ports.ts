import type { BatchBuyerPool } from '@gyblos/payments-upto/batch-session';

import { bounded } from './operation';

export function withOpeningPorts<Pool extends object>(
  managers: ReadonlyMap<
    string,
    {
      releaseHeldOpening(signal: AbortSignal): Promise<boolean>;
      checkHeldOpening(signal: AbortSignal): Promise<boolean>;
    }
  >,
  load: () => Promise<BatchBuyerPool>,
  base: Pool,
) {
  return {
    ...base,
    resolveOpening: async (
      id: string,
      channelId: string,
      requestId: string | null,
      signal: AbortSignal,
    ) => {
      signal.throwIfAborted();
      const pool = await bounded(load(), signal);
      signal.throwIfAborted();
      return pool.resolve(id, undefined, channelId, requestId);
    },
    releaseHeldOpening: async (id: string, signal: AbortSignal) =>
      (await managers.get(id)?.releaseHeldOpening(signal)) === true,
    checkHeldOpening: async (id: string, signal: AbortSignal) =>
      (await managers.get(id)?.checkHeldOpening(signal)) === true,
  };
}
