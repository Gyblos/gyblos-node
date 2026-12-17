import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';

import { FundedChannelShortfallError } from './usable-channel-choice';

interface Sparing {
  sparing?: Map<string, boolean>;
}

function freeable(error: unknown) {
  return (
    error instanceof InsufficientWalletBalanceError &&
    !(error instanceof FundedChannelShortfallError)
  );
}
export function idleFreeing(state: Sparing) {
  return (requestId: string) => {
    if (!state.sparing?.has(requestId)) return true;
    state.sparing.set(requestId, true);
    return false;
  };
}
export function spareIdle<T>(
  state: Sparing,
  policy: () => Parameters<BuyerRoutePorts<T>['select']>[2] | undefined,
  ports: BuyerRoutePorts<T>,
): BuyerRoutePorts<T> {
  return {
    ...ports,
    async paid(winner, ...rest) {
      if (policy()?.pinnedNodeId === winner.nodeId)
        return ports.paid(winner, ...rest);
      const sparing = (state.sparing ??= new Map());
      const requestId = winner.quote.offer.requestId;
      sparing.set(requestId, false);
      try {
        return await ports.paid(winner, ...rest);
      } catch (error) {
        if (!sparing.get(requestId) || !freeable(error)) throw error;
      } finally {
        sparing.delete(requestId);
      }
      return ports.paid(winner, ...rest);
    },
  };
}
