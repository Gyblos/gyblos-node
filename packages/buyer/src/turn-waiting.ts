import { UnsentSellerBusyError } from '@gyblos/node/buyer-paid-error';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';

import { patientWait, toldOnce } from './busy-wait';
import { heldQuestion } from './held-question';
import { listingRenewal } from './listing-renewal';
import type { ChatRequestDispatch } from './model-routes';

export function turnWaiting(
  config: Parameters<typeof patientWait>[0],
  { onSellerBusy }: { onSellerBusy?: (() => void) | undefined },
  dispatch: ChatRequestDispatch | undefined,
  { releaseConnection }: { releaseConnection: (nodeId: string) => void },
) {
  const once = toldOnce(onSellerBusy);
  const sellerBusy = (busy: boolean) => {
    once(busy);
    dispatch?.notice?.busy(busy);
  };
  const renewal = listingRenewal(undefined, patientWait(config, { dispatch }), {
    sellerBusy,
    rest: (nodeIds) => nodeIds.forEach(releaseConnection),
  });
  const hold = heldQuestion(dispatch, renewal.wait);
  return {
    renewal,
    ports: { sellerBusy, hold, busySellers: renewal.wait.busyNow },
  };
}

type Relist = NonNullable<BuyerRoutePorts<unknown>['relist']>;

export function busySellers(
  usable: () => Promise<string[]>,
  { sawBusy }: { sawBusy?: (nodeId: string) => boolean },
) {
  const busy = new Set<string>();
  let short: { error: unknown } | undefined;
  const holds = async (refusing: string) => {
    const held = await usable().catch(() => []);
    return held.some(
      (id) => id !== refusing && (busy.has(id) || sawBusy?.(id)),
    );
  };
  return {
    holds,
    note(error: unknown) {
      if (error instanceof UnsentSellerBusyError) busy.add(error.nodeId);
    },
    async cannotPay(refusing: string, error: unknown) {
      if (!(await holds(refusing))) throw error;
      short = { error };
    },
    short: () => short !== undefined,
    settle() {
      short = undefined;
    },
    keepsPrice: () => !short || busy.size > 0,
    relisting:
      (relist: Relist): Relist =>
      async (error, signal) => {
        if (await relist(error, signal)) return true;
        if (short) throw short.error;
        return false;
      },
  };
}
