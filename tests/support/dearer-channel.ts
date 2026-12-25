import type { TestContext } from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import {
  BUYER_SELECTION_CODES,
  SELLER_FAILURE_PHASES,
} from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { busyRefusals, listingRenewal } from '@gyblos/buyer/listing-renewal';
import { affordableRouteSelect } from '@gyblos/buyer/quote-selection';
import * as retiring from '@gyblos/buyer/session-retirement';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import {
  InsufficientWalletBalanceError,
  UnfundedChannelError,
  UnsentSellerBusyError,
} from '@gyblos/node/buyer-paid-error';
import {
  createBuyerRouter,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';
import { UnsentLongRequestError } from '@gyblos/node/buyer-session';
import { CONTROL_CODES, REASONING_LEVELS } from '@gyblos/protocol/constants';
import { UnsentChannelLimitError } from '@gyblos/protocol/payment-session';

import { batchQuote } from './batch-quote';
import { none, POOL } from './session-retirement';

type Price = number | readonly [input: number, output: number];
const both = (price: Price) => {
  const [input, output] = typeof price === 'number' ? [price, price] : price;
  return {
    inputAtomicPerMtok: String(input),
    outputAtomicPerMtok: String(output),
  };
};
export const DEARER_MOST = 100;
const MONEY = 1_000_000_000_000n;

interface Market {
  sellers: Record<string, Price>;
  open: string[];
  busyMs?: Record<string, number>;
  onBusy?: string;
  left?: Record<string, bigint>;
  tooLong?: string;
  funded?: string;
  busyQuestion?: string;
  waitable?: boolean;
  pinnedNodeId?: string;
  chosen?: boolean;
  softPin?: boolean;
  state?: retiring.RetirementState;
  anySeller?: boolean;
  capped?: boolean;
}

export async function askDearerMarket(t: TestContext, market: Market) {
  const { sellers, open, pinnedNodeId, chosen, state = {} } = market;
  const { quote } = await batchQuote();
  const routing = parseBuyerRoutingPolicy({
    allowPinnedFallback: market.softPin === true,
    ...(market.onBusy && { onBusy: market.onBusy }),
  });
  const router = createBuyerRouter({
    policy: routing,
    pinnedNodeId,
    priceCeilings: both(DEARER_MOST),
    unresolved: async () => false,
    reference: async (nodeId) => both(sellers[nodeId] ?? 0),
    noCandidates: noCandidateLeft,
  });
  t.after(() => router.close());
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const now = () => Date.now() - start;
  const busy = (id: string) => now() < (market.busyMs?.[id] ?? 0);
  const wait = busyWait(routing, {
    now: Date.now,
    pause: async (ms) => t.mock.timers.setTime(Date.now() + ms),
  });
  const renewal = listingRenewal(undefined, wait);
  const paid: string[] = [];
  const reuseOnly: boolean[] = [];
  const sellerOf = new Map<object, string>();
  let waitedMs = 0;
  let refusesOnce = market.busyQuestion;
  const shortWallet = () =>
    new InsufficientWalletBalanceError({
      required_atomic: '1000000',
      balance_atomic: '0',
      network: 'network',
      mint: 'mint',
      deposit_address: 'buyer',
    });
  const ports: BuyerRoutePorts<string> = {
    free: async ({ nodeId }) => nodeId,
    relist: renewal.turn,
    async select(excluded, _signal, route) {
      const { pinnedNodeId: pin, priceCeilings, waitingFor } = route;
      const heard = wait.watching(undefined);
      if (market.anySeller && pin !== waitingFor)
        throw new FreeSelectionFailure({
          ok: false,
          code: SELLER_SELECTION_CODES.PINNED_REJECTED,
        });
      const nodeId = Object.keys(sellers).find((id) => {
        if (excluded.has(id) || (pin ?? id) !== id) return false;
        const { inputAtomicPerMtok, outputAtomicPerMtok } = both(sellers[id]!);
        if (
          Number(inputAtomicPerMtok) >
            Number(priceCeilings.inputAtomicPerMtok) ||
          Number(outputAtomicPerMtok) >
            Number(priceCeilings.outputAtomicPerMtok)
        )
          return false;
        if (busy(id))
          heard.onSellerFailure({
            nodeId: id,
            phase: SELLER_FAILURE_PHASES.QUOTE,
            code: CONTROL_CODES.BUSY,
          });
        return !busy(id);
      });
      if (nodeId === undefined && pin !== undefined && busy(pin))
        throw new UnsentSellerBusyError(pin, true);
      if (nodeId === undefined)
        throw new FreeSelectionFailure({
          ok: false,
          code: BUYER_SELECTION_CODES.NO_OFFER,
        });
      const price = sellers[nodeId]!;
      const free = price === 0;
      const offer = {
        ...quote.offer,
        prices: both(price),
        reasoning: free ? REASONING_LEVELS.OFF : REASONING_LEVELS.HIGH,
        ...(free && { maxAtomic: '0' }),
      };
      const quoted = { ...quote, offer };
      sellerOf.set(quoted, nodeId);
      return { nodeId, quote: quoted };
    },
    async paid(winner) {
      const { nodeId } = winner;
      paid.push(nodeId);
      reuseOnly.push(retiring.paysFromOpenChannel(winner, false));
      if (nodeId === refusesOnce) {
        refusesOnce = undefined;
        throw new UnsentSellerBusyError(nodeId, market.waitable);
      }
      if (nodeId === market.tooLong)
        throw new UnsentLongRequestError(nodeId, new Error('too long'));
      if (nodeId === market.funded) return nodeId;
      if (open.includes(nodeId)) {
        if ((market.left?.[nodeId] ?? MONEY) >= BigInt(quote.offer.maxAtomic))
          return nodeId;
        throw market.capped
          ? new UnsentChannelLimitError(nodeId)
          : new UnfundedChannelError(nodeId);
      }
      throw shortWallet();
    },
  };
  const affordable = affordableRouteSelect(
    ports.select,
    {
      preflight: async (quoted) => {
        const funded = [...open, market.funded, refusesOnce].includes(
          sellerOf.get(quoted),
        );
        if (!funded) throw shortWallet();
      },
    },
    undefined,
  );
  const long = retiring.refusals(
    state,
    {
      ...POOL,
      routing,
      pinnedNodeId,
      chosen,
      ...busyRefusals(renewal),
      openAtomic: async (nodeId) => String(market.left?.[nodeId] ?? MONEY),
    },
    async () => open,
    none,
  );
  const routed = long.route({
    ...ports,
    ...(market.anySeller && { select: affordable }),
    takeRefusal: long.takeRefusal,
    paid: (winner, ...rest) =>
      long.paid(winner.nodeId, () => ports.paid(winner, ...rest)),
  });
  const asked = router
    .execute(
      { ...routed, relist: long.relisting(ports.relist!) },
      AbortSignal.timeout(20_000),
    )
    .catch(long.fail((error) => error))
    .then(({ result }) => result)
    .finally(() => {
      waitedMs = now();
      t.mock.timers.reset();
    });
  return { asked, paid, reuseOnly, waitedMs: () => waitedMs };
}
