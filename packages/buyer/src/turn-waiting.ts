import type { BuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import {
  InsufficientWalletBalanceError,
  UnfundedChannelError,
  UnsentSellerBusyError,
} from '@gyblos/node/buyer-paid-error';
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

export interface PayingSellers {
  selections?: ReadonlyMap<string, { nodeId: string }>;
  opening?: () => Promise<string[]>;
}

const CHEAPER_TURN_MS = 5_000;
interface BusySigns {
  sawBusy?: (nodeId: string) => boolean;
  isBusy?: (nodeId: string) => boolean;
  markBusy?: (nodeId: string) => void;
  routing?: BuyerRoutingPolicy;
}
function cheaperFirst(
  awaited: (...besides: string[]) => Promise<string[]>,
  refused: (nodeId: string) => boolean,
  { isBusy = () => true, markBusy, routing }: BusySigns,
) {
  let since: number | undefined;
  let waited = routing?.onBusy === BUYER_BUSY_POLICIES.REJECT;
  return {
    async turnFirst(
      refusing: string,
      held: string,
      quotes: (nodeId: string) => Promise<boolean>,
    ) {
      if (since !== undefined && Date.now() - since >= CHEAPER_TURN_MS)
        waited = true;
      if (waited) return false;
      for (const id of await awaited(refusing, held))
        if (refused(id) || (await quotes(id)) || isBusy(id)) {
          since ??= Date.now();
          markBusy?.(id);
          return true;
        }
      return false;
    },
    lastCall() {
      const last = since !== undefined && !waited;
      waited ||= last;
      return last;
    },
  };
}
export function busySellers(
  usable: () => Promise<string[]>,
  signs: BusySigns,
  { selections, opening = async () => [] }: PayingSellers = {},
) {
  const busy = new Set<string>();
  const payingNow = () =>
    [...(selections?.values() ?? [])].map(({ nodeId }) => nodeId);
  const held = async () => {
    const now = payingNow();
    const open = await usable().catch(() => []);
    return [
      ...new Set([...open, ...(await opening().catch(() => [])), ...now]),
    ];
  };
  let wasShort = false;
  let paying: string[] = [];
  let passed: ReadonlySet<string> = new Set();
  let short: { error: unknown; refusing: string } | undefined;
  const awaited = async (...besides: string[]) =>
    [...new Set([...(await held()), ...paying])].filter(
      (id) =>
        !besides.includes(id) &&
        (busy.has(id) || passed.has(id) || signs.sawBusy?.(id)),
    );
  const dearer = cheaperFirst(
    awaited,
    (id) => busy.has(id) || passed.has(id),
    signs,
  );
  const holds = async (refusing: string) =>
    (await awaited(refusing)).length > 0;
  return {
    usable,
    held,
    holds,
    turnFirst: dearer.turnFirst,
    note(
      error: unknown,
      route?: { sellerBusy?: boolean },
      tried: ReadonlySet<string> = new Set(),
    ) {
      paying = payingNow();
      passed = route?.sellerBusy ? tried : new Set();
      if (error instanceof UnsentSellerBusyError) busy.add(error.nodeId);
      wasShort ||=
        error instanceof InsufficientWalletBalanceError ||
        error instanceof UnfundedChannelError;
    },
    async cannotPay(refusing: string, error: unknown) {
      if (!(await holds(refusing))) throw error;
      short = { error, refusing };
    },
    short: () => short !== undefined,
    wasShort: () => wasShort,
    shortAt: () => (wasShort ? short?.refusing : undefined),
    settle() {
      short = undefined;
    },
    keepsPrice: () => !short || busy.size > 0,
    relisting:
      (relist: Relist): Relist =>
      async (error, signal) => {
        if (await relist(error, signal)) return true;
        if (short && dearer.lastCall()) return true;
        if (short) throw short.error;
        return false;
      },
  };
}
