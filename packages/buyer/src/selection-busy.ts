// Opt-in semantic busy result for a fixed seller; diagnostics and ordinary selection remain unchanged.
import { CONTROL_CODES } from '@gyblos/protocol/constants';
import { ControlError } from '@gyblos/protocol/control-validation';

import { SellerRefusal } from './control';
import {
  selectVerifiedBuyerQuote,
  type VerifiedSelectionDependencies,
} from './selection';
import type { BuyerSelectionConfig } from './selection-config';

export interface BusySelectionDependencies extends VerifiedSelectionDependencies {
  onPinnedBusy?: (nodeId: string) => never;
}
export async function selectBusyAwareBuyerQuote(
  config: BuyerSelectionConfig,
  dependencies: BusySelectionDependencies,
  signal?: AbortSignal,
) {
  if (!dependencies.onPinnedBusy || !config.pinnedNodeId)
    return selectVerifiedBuyerQuote(config, dependencies, signal);
  let busy = false;
  const result = await selectVerifiedBuyerQuote(
    config,
    {
      ...dependencies,
      connect: async (seller) => {
        const client = await dependencies.connect(seller);
        const observe = async <T>(
          read: () => Promise<T>,
          refusal: typeof ControlError,
        ) => {
          busy = false;
          try {
            return await read();
          } catch (error) {
            busy =
              seller.nodeId === config.pinnedNodeId &&
              error instanceof refusal &&
              error.code === CONTROL_CODES.BUSY;
            throw error;
          }
        };
        return {
          getCatalog: (...args) =>
            observe(() => client.getCatalog(...args), SellerRefusal),
          getPresence: (...args) =>
            observe(() => client.getPresence(...args), SellerRefusal),
          close: () => client.close(),
          ...(client.release ? { release: client.release.bind(client) } : {}),
          ...(client.useCatalog
            ? { useCatalog: client.useCatalog.bind(client) }
            : {}),
          requestOffer: (...args) =>
            observe(() => client.requestOffer(...args), ControlError),
        };
      },
    },
    signal,
  );
  if (!result.ok && busy && !signal?.aborted)
    dependencies.onPinnedBusy(config.pinnedNodeId);
  return result;
}
