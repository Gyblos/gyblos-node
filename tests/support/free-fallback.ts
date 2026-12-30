import { busyWait } from '@gyblos/buyer/busy-wait';
import {
  BUYER_SELECTION_CODES,
  SELLER_FAILURE_PHASES,
} from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { busyRefusals, listingRenewal } from '@gyblos/buyer/listing-renewal';
import { delegatedFreeResends } from '@gyblos/buyer/quote-selection';
import type { SellerFailure } from '@gyblos/buyer/seller-failures';
import { fittingSelect } from '@gyblos/buyer/session-free';
import * as retiring from '@gyblos/buyer/session-retirement';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import {
  BUYER_BUSY_POLICIES,
  SELLER_SELECTION_CODES,
} from '@gyblos/core/constants';
import {
  InsufficientWalletBalanceError,
  UnsentBalanceFreeingError,
  UnsentSellerBusyError,
} from '@gyblos/node/buyer-paid-error';
import {
  createBuyerRouter,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';
import {
  UnsentChannelRequestError,
  UnsentSellerChoiceError,
} from '@gyblos/node/buyer-session';
import { OVERBILLED_KINDS } from '@gyblos/node/constants';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import {
  CONTROL_CODES,
  FREE_CHAT_ROLES,
  FREE_EXECUTION_CODES,
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
  UnsentChannelCountError,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { batchQuote } from './batch-quote';
import { none, POOL, prices } from './session-retirement';

export const FREE = { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' };
export const REFUSALS = [
  [
    'an exhausted channel under ask or stop',
    () => new UnsentSellerChoiceError(SESSION_CODES.REPLACEMENT_REQUIRED, 'A'),
  ],
  [
    'a wallet balance short of a deposit',
    () =>
      new InsufficientWalletBalanceError({
        required_atomic: '1000000',
        balance_atomic: '1',
        network: 'network',
        mint: 'mint',
        deposit_address: 'buyer',
      }),
  ],
  ['the continue limit', () => new UnsentChannelLimitError('A')],
  ['the open-channel cap', () => new UnsentChannelCountError('A')],
] as const;
export const UNREAD = [
  [
    'the network that reads the wallet is down',
    () =>
      new UnsentChannelRequestError(
        'A',
        new PaymentSessionError(SESSION_CODES.UNAVAILABLE),
      ),
  ],
  [
    'the seller takes too long to close a channel',
    () =>
      new UnsentChannelRequestError(
        'A',
        new BatchChannelError(PAID_EXECUTION_CODES.TIMEOUT),
      ),
  ],
  [
    'the state of its channel cannot be read',
    () => new UnsentSellerChoiceError(SESSION_CODES.STATUS_UNKNOWN, 'A'),
  ],
] as const;

const tooLong = ({ contextTokens }: { contextTokens: number }) => ({
  role: FREE_CHAT_ROLES.USER,
  content: 'word '.repeat(contextTokens),
});
export async function askWithFree(
  refusal: () => Error,
  level: ReasoningLevel,
  {
    pinnedNodeId,
    ...waiting
  }: {
    pinnedNodeId?: string;
    busy?: string;
    busyFor?: number;
    limitedFor?: number;
    free?: boolean;
    passes?: boolean;
    missedAs?: SellerFailure['code'];
    other?: () => Error;
    tooLong?: boolean;
    received?: Error;
    closing?: boolean;
    cooling?: number | undefined;
    reject?: boolean;
    softPin?: boolean;
    stopped?: 'closes' | 'stays' | 'small';
    kept?: 'dropped' | 'busy';
    wait?: boolean;
    holder?: 'idle' | 'busy' | 'soon';
    closesIdle?: boolean;
    requoted?: { maxAtomic?: string; prices?: typeof FREE } | 'gone';
  } = {},
  seen = { paid: 0, pauses: 0, quotes: 0, held: 0 },
) {
  const { quote } = await batchQuote();
  const sellers = [
    { nodeId: 'A', reasoning: level, prices: quote.offer.prices },
    ...(waiting.other
      ? [{ nodeId: 'B', reasoning: level, prices: quote.offer.prices }]
      : []),
    {
      nodeId: 'F',
      reasoning: REASONING_LEVELS.OFF,
      prices: FREE,
      maxAtomic: '0',
    },
  ];
  const routing = {
    ...parseBuyerRoutingPolicy(undefined),
    allowPinnedFallback: waiting.softPin === true,
    ...(waiting.reject && { onBusy: BUYER_BUSY_POLICIES.REJECT }),
    ...(waiting.wait && { onBusy: BUYER_BUSY_POLICIES.WAIT }),
  };
  const router = createBuyerRouter({
    policy: routing,
    priceCeilings: prices,
    pinnedNodeId,
    unresolved: async () => false,
    reference: async () => quote.offer.prices,
    noCandidates: noCandidateLeft,
  });
  let { busyFor = 0, limitedFor = 0 } = waiting;
  const wait = busyWait(routing, {
    pause: async () => void seen.pauses++,
  });
  if (waiting.busy) wait.mark(waiting.busy);
  const state: retiring.RetirementState = {};
  if (waiting.stopped)
    retiring
      .overbilledPort(state)
      .onOverbilled('C', OVERBILLED_KINDS.IMPOSSIBLE);
  const pool = retiring.channels(state, async () => undefined);
  const refusals = retiring.refusals(
    state,
    {
      ...POOL,
      routing,
      pinnedNodeId,
      ...busyRefusals(listingRenewal(undefined, wait)),
    },
    async () => [
      ...(waiting.other ? ['B'] : []),
      ...(waiting.stopped ? ['C'] : []),
      ...(waiting.holder ? ['D'] : []),
    ],
    none,
  );
  const retries = delegatedFreeResends(waiting.kept === 'dropped');
  const ports: BuyerRoutePorts<string> = {
    async free({ nodeId }) {
      if (waiting.received) throw waiting.received;
      if (waiting.kept) {
        const { BUSY, TIMEOUT } = FREE_EXECUTION_CODES;
        if (waiting.kept === 'busy')
          retries.lost.add(
            Object.assign(new UnsentSellerBusyError(nodeId, true), {
              answer: new FreeClientError(BUSY, true, true),
            }),
          );
        else retries.onResend?.(new FreeClientError(TIMEOUT, true));
        return undefined;
      }
      return waiting.passes ? undefined : nodeId;
    },
    async select(excluded, _signal, policy) {
      const heard = wait.watching(undefined);
      const pin = 'pinnedNodeId' in policy ? policy.pinnedNodeId : pinnedNodeId;
      if (
        waiting.holder === 'soon' &&
        seen.held > 0 &&
        (pin ?? 'D') === 'D' &&
        policy.priceCeilings.outputAtomicPerMtok !== '0'
      )
        return { nodeId: 'D', quote };
      if (pin === 'D') seen.held++;
      if (pin === 'D' && waiting.holder !== 'idle')
        heard.onSellerFailure({
          nodeId: 'D',
          phase: SELLER_FAILURE_PHASES.QUOTE,
          code: CONTROL_CODES.BUSY,
        });
      const seller = sellers.find(
        ({ nodeId, prices: { outputAtomicPerMtok } }) =>
          !excluded.has(nodeId) &&
          (nodeId !== 'F' || waiting.free !== false) &&
          (nodeId !== 'F' || !waiting.closing || policy.awaitClosed) &&
          (pin ?? nodeId) === nodeId &&
          BigInt(outputAtomicPerMtok) <=
            BigInt(policy.priceCeilings.outputAtomicPerMtok),
      );
      if (!seller)
        throw new FreeSelectionFailure(
          { ok: false, code: SELLER_SELECTION_CODES.NO_CANDIDATES },
          waiting.cooling,
        );
      const { nodeId, ...listed } = seller;
      const again = nodeId === 'A' && seen.quotes++ > 0 && waiting.requoted;
      if (again === 'gone') throw new Error('No quote');
      const terms = { ...listed, ...again };
      if (nodeId === 'F' && limitedFor-- > 0) {
        wait.limited(1);
        throw new FreeSelectionFailure(
          {
            ok: false,
            code: SELLER_SELECTION_CODES.RATE_LIMITED,
            cooldownUntil: 1,
          },
          1,
        );
      }
      if (nodeId === 'F' && busyFor-- > 0) {
        heard.onSellerFailure({
          nodeId,
          phase: SELLER_FAILURE_PHASES.QUOTE,
          code: (busyFor === 0 && waiting.missedAs) || CONTROL_CODES.BUSY,
        });
        heard.unserved(new Map(), new Map());
        throw new FreeSelectionFailure(
          { ok: false, code: BUYER_SELECTION_CODES.NO_OFFER },
          waiting.cooling,
        );
      }
      return {
        nodeId,
        quote: { ...quote, offer: { ...quote.offer, ...terms } },
      };
    },
    paid: ({ nodeId, quote: { offer } }) =>
      refusals.paid(nodeId, async () => {
        seen.paid++;
        const frees = nodeId === 'A' && !pool.sparesIdle(offer.requestId);
        if (frees && waiting.closesIdle) return nodeId;
        if (frees && waiting.stopped && waiting.stopped !== 'small') {
          if (waiting.stopped === 'closes') return nodeId;
          throw new UnsentBalanceFreeingError(nodeId);
        }
        if (nodeId === 'D') return nodeId;
        throw nodeId === 'B' && waiting.other ? waiting.other() : refusal();
      }),
  };
  let unfit = false;
  const input = {
    messages: waiting.tooLong ? [tooLong(quote.offer.model)] : [],
    maxTokens: quote.offer.maxTokens,
  };
  const select = fittingSelect(
    ports.select,
    input,
    () => void (unfit = true),
    routing,
  );
  try {
    const answer = await router
      .execute(refusals.route({ ...ports, select }), AbortSignal.timeout(1000))
      .catch(refusals.fail((error) => retries.selectionError(error, unfit)));
    return answer.result;
  } finally {
    await router.close();
  }
}
