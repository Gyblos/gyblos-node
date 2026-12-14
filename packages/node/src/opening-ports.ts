import type { BatchBuyerPool } from '@gyblos/payments-upto/batch-session';

export function withOpeningPorts<Pool extends object>(
  managers: ReadonlyMap<
    string,
    { releaseHeldOpening(signal: AbortSignal): Promise<boolean> }
  >,
  load: () => Promise<BatchBuyerPool>,
  base: Pool,
) {
  return {
    ...base,
    resolveOpening: (id: string, channelId: string) =>
      load().then((pool) => pool.resolve(id, undefined, channelId)),
    releaseHeldOpening: async (id: string, signal: AbortSignal) =>
      (await managers.get(id)?.releaseHeldOpening(signal)) === true,
  };
}
