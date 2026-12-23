import { UnsentSellerBusyError } from '@gyblos/node/buyer-paid-error';

import { patientWait, toldOnce } from './busy-wait';
import { listingRenewal } from './listing-renewal';
import type { RoutedModel } from './model-routes';

export function turnWaiting(
  config: Parameters<typeof patientWait>[0],
  { onSellerBusy }: { onSellerBusy?: (() => void) | undefined },
  model: RoutedModel | undefined,
  { releaseConnection }: { releaseConnection: (nodeId: string) => void },
) {
  const sellerBusy = toldOnce(onSellerBusy);
  const renewal = listingRenewal(undefined, patientWait(config), {
    sellerBusy,
    rest: (nodeIds) => nodeIds.forEach(releaseConnection),
    sellerWait: (waiting) => {
      if (!model?.dispatch?.dispatched) model?.sellerWait?.(waiting);
    },
  });
  return { renewal, ports: { sellerBusy, relist: renewal.turn } };
}

export function busySellers(
  usable: () => Promise<string[]>,
  { sawBusy }: { sawBusy?: (nodeId: string) => boolean },
) {
  const busy = new Set<string>();
  return {
    note(error: unknown) {
      if (error instanceof UnsentSellerBusyError) busy.add(error.nodeId);
    },
    paysSoon: async (refusing: string) =>
      (await usable().catch(() => [])).some(
        (id) => id !== refusing && (busy.has(id) || sawBusy?.(id)),
      ),
  };
}
