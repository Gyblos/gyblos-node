import {
  DeclinedChannelRequest,
  DeclinedExpiredQuote,
  ExpiredFundedQuoteError,
  type BuyerStopping,
} from '@gyblos/node/batch-buyer';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import { SESSION_VERDICTS } from '@gyblos/node/constants';
import type { PoolQuestion } from '@gyblos/node/idle-deposit-release';
import type { SessionApproval } from '@gyblos/node/session-accounting';
import type { ChannelRecharger } from '@gyblos/node/session-backend';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { channelRecharger } from './channel-recharge';
import type { ChatPayment } from './free-sse';
import type { ListingRenewal } from './listing-renewal';
import type { ChatRequestDispatch } from './model-routes';
import type { SelectionEntry, SessionState } from './session-manager';

export interface TurnPorts {
  dispatch?: ChatRequestDispatch;
  stopping?: BuyerStopping;
  stop?: () => boolean;
  question?: PoolQuestion | undefined;
  raisedFrom?: TokenPricesV2;
}

export function stoppableTurn(current: AbortSignal) {
  const work = new AbortController();
  const halt = new AbortController();
  let dispatched = false;
  const cancel = () => (dispatched ? halt : work).abort(current.reason);
  current.addEventListener('abort', cancel, { once: true });
  if (current.aborted) cancel();
  return {
    work: work.signal,
    stopping: {
      halt: halt.signal,
      cut: () => work.abort(halt.signal.reason),
    },
    stop() {
      if (dispatched) halt.abort();
      return dispatched;
    },
    dispatched() {
      dispatched = true;
    },
    refused(
      error: unknown,
      nodeId: string,
      dispatch: ChatRequestDispatch | undefined,
    ) {
      const busy = error instanceof UnsentSellerBusyError;
      if (dispatch && (busy || error instanceof DeclinedChannelRequest))
        dispatch.refused = true;
      return halt.signal.aborted &&
        (busy || error instanceof DeclinedExpiredQuote)
        ? new DeclinedChannelRequest(nodeId)
        : error;
    },
    close({ selections, sending }: SessionState, id: string) {
      selections.delete(id);
      sending.delete(id);
      current.removeEventListener('abort', cancel);
    },
  };
}

export const stopAnswers =
  (state: Pick<SessionState, 'selections' | 'resting'>) => () => {
    const rests = [...(state.resting ?? [])];
    for (const stop of rests) stop();
    const answers = [...state.selections.values()].map((turn) => turn.stop?.());
    return rests.length > 0 || answers.includes(true);
  };

export function stoppableRests(
  state: Pick<SessionState, 'resting'>,
  current: AbortSignal,
  engineRest: ListingRenewal['engineRest'],
  dispatch?: ChatRequestDispatch,
) {
  const halt = new AbortController();
  const signal = AbortSignal.any([current, halt.signal]);
  const resting = (state.resting ??= new Set());
  const stop = () => halt.abort();
  const enter = () => {
    resting.add(stop);
    if (dispatch) dispatch.endRest = stop;
  };
  const leave = () => {
    resting.delete(stop);
    delete dispatch?.endRest;
  };
  return {
    async rest(nodeId: string, unpriced: boolean) {
      if (halt.signal.aborted) return undefined;
      enter();
      let limit: AbortSignal | undefined;
      try {
        limit = await engineRest(nodeId, signal, unpriced);
      } catch (cause) {
        current.throwIfAborted();
        if (!halt.signal.aborted) throw cause;
      } finally {
        if (!limit) leave();
      }
      return limit;
    },
    async priced<T>(quote: Promise<T>) {
      try {
        const next = await quote;
        if (halt.signal.aborted)
          throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
        return next;
      } finally {
        leave();
      }
    },
  };
}

export const selectionPorts = ({
  selections,
}: Pick<SessionState, 'selections'>) => ({
  unsentRelease: (id: string) => selections.get(id)?.permission?.releaseUnsent,
  credentialId: (id: string) => selections.get(id)?.permission?.keyId,
  stopping: (id: string) => selections.get(id)?.stopping,
});

const rechargerExcept = (
  onlyOpen: (requestId: string) => boolean,
): ChannelRecharger => ({
  ...channelRecharger,
  afterAnswer(state, opened, quote) {
    if (!onlyOpen(quote.offer.requestId) || opened.financial.topUp?.pending())
      channelRecharger.afterAnswer(state, opened, quote);
  },
  async forQuestion(state, opened, quote, ...rest) {
    if (!onlyOpen(quote.offer.requestId) || opened.financial.topUp?.pending())
      await channelRecharger.forQuestion(state, opened, quote, ...rest);
  },
});

export const waitingPorts = ({
  selections,
}: {
  selections: ReadonlyMap<
    string,
    Pick<SelectionEntry, 'dispatch' | 'progress' | 'question' | 'raisedFrom'>
  >;
}) => ({
  queueWhenFull: true,
  askedAt: (id: string) => selections.get(id)?.dispatch?.askedAt,
  question: (id: string) => selections.get(id)?.question,
  recharger: rechargerExcept(
    (id) => selections.get(id)?.raisedFrom !== undefined,
  ),
  onWaited: (id: string) => selections.get(id)?.progress?.(),
});

export const approvedPayment = (
  maxAtomic: string,
  approval: SessionApproval,
): ChatPayment => ({
  verdict: SESSION_VERDICTS.APPROVED,
  maxAtomic,
  expectedAtomic: approval.approvedAtomic,
  chargedAtomic: null,
  sellerAtomic: null,
  feeAtomic: null,
  refundedAtomic: null,
  recorded: true,
  session: approval,
});
