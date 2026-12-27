// Maps the authenticated buyer's channel failures without exposing credentials or remote errors.
import { HTTP_STATUS } from '@gyblos/config';
import { BuyerRoutingError } from '@gyblos/core/buyer-routing';
import { BUYER_ROUTING_CODES } from '@gyblos/core/constants';
import { SessionContextOverflow } from '@gyblos/core/session-input';
import {
  DeclinedChannelRequest,
  UnchargedCutError,
  UnsentChannelPeerError,
  UnsentOpeningError,
  UnsentSessionPreflightError,
} from '@gyblos/node/batch-buyer';
import {
  channelBlockerMessage,
  minutesUntil,
  stoppedSellerMessage,
} from '@gyblos/node/buyer-channel-message';
import {
  InsufficientWalletBalanceError,
  PaidBuyerError,
  UnsentBalanceFreeingError,
} from '@gyblos/node/buyer-paid-error';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import {
  UnsentChannelRequestError,
  UnsentLongRequestError,
  UnsentPausedSellerError,
  UnsentSellerChoiceError,
} from '@gyblos/node/buyer-session';
import { bounded } from '@gyblos/node/operation';
import {
  UnsentChannelCountError,
  UnsentChannelLimitError,
} from '@gyblos/node/session-policy';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { isChannelBlocker } from '@gyblos/protocol/buyer-api';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { PaymentError } from '@gyblos/protocol/payment';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import { BatchClientError } from '@gyblos/transport-iroh/batch-client';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { buyerApiKeyErrorView } from './api-key-http';
import { FREE_CHAT_DETAILS } from './chat-constants';
import { chatErrorReason } from './chat-error-reason';
import { freeErrorView } from './chat-errors';
import { FREE_BUYER_CODES, PAID_BUYER_CODES } from './constants';
import {
  AfterFreeDispatch,
  FreeBuyerError,
  UnsentAdmissionTimeout,
} from './free-chat-error';
import type { ChatErrorView } from './free-http';
import { UnpricedSellerError } from './listing-record';
import { provenRefusal, type ChatRequestDispatch } from './model-routes';
import { StoppedSellerError } from './stopped-seller';
import { FreeSellerAwayError } from './usable-channel-choice';

const unavailable = (
  code: ChatErrorView['code'],
  neverSent: boolean,
): ChatErrorView => ({
  code,
  status:
    code === PAID_EXECUTION_CODES.TIMEOUT
      ? HTTP_STATUS.gatewayTimeout
      : HTTP_STATUS.serviceUnavailable,
  neverSent,
  stop: {},
});

const isPaidTimeout = (error: unknown) =>
  (error instanceof FreeBuyerError &&
    error.code === FREE_BUYER_CODES.TIMEOUT) ||
  (error instanceof DOMException && error.name === 'TimeoutError');
const provenUnsent = (
  error: PaymentSessionError | BatchChannelError,
  dispatch: ChatRequestDispatch | undefined,
) =>
  dispatch?.paid === true &&
  !dispatch.dispatched &&
  !(error instanceof BatchChannelError && error.remote) &&
  !(error instanceof BatchClientError && error.sent);
const isUnsentChannelError = (error: unknown) =>
  error instanceof UnsentOpeningError ||
  error instanceof UnsentSessionPreflightError ||
  error instanceof UnsentSellerChoiceError ||
  error instanceof UnsentChannelPeerError;

export function unaffordableSessionQuote(
  error: unknown,
): error is BatchChannelError {
  return (
    error instanceof UnsentSessionPreflightError &&
    error.code === PAID_EXECUTION_CODES.BUDGET_EXHAUSTED
  );
}

export function unfitSessionQuote(error: unknown): error is BatchChannelError {
  return (
    error instanceof UnsentSessionPreflightError &&
    (error.code === PAID_EXECUTION_CODES.BUDGET_EXHAUSTED ||
      error.code === PAID_EXECUTION_CODES.UNSUPPORTED)
  );
}

// Applies only around local recounting and quote verification, before opening a channel or sending input.
export async function unsentSessionPreflight<T>(
  operation: Promise<T>,
  signal: AbortSignal,
) {
  try {
    return await bounded(operation, signal);
  } catch (error) {
    if (error instanceof SessionContextOverflow) throw error;
    if (
      error instanceof PaymentSessionError ||
      (error instanceof BatchChannelError && !error.remote)
    )
      throw new UnsentSessionPreflightError(error.code);
    if (error instanceof DOMException && error.name === 'TimeoutError')
      throw new UnsentSessionPreflightError(PAID_EXECUTION_CODES.TIMEOUT);
    throw error;
  }
}

function unpricedView(error: UnpricedSellerError): ChatErrorView {
  return {
    ...unavailable(error.code, true),
    status: HTTP_STATUS.badRequest,
    detail:
      'This seller has no confirmed price for this buyer, and no complete discovery index read by this buyer lists it (none is configured, or the read stopped before the last page), so its price cannot be checked. Choose another seller. In the command line, pass --accept-price-change to pay its current price; `gyblos buyer sellers` lists the sellers.',
  };
}
const provenUncharged = (error: unknown): boolean =>
  error instanceof UnsentOpeningError
    ? error.proven
    : error instanceof UnsentChannelRequestError
      ? (error.cause instanceof PaymentSessionError &&
          error.cause.cause === undefined) ||
        (error.cause instanceof UnsentOpeningError && error.cause.proven)
      : error instanceof UnsentSellerChoiceError ||
        error instanceof UnsentChannelLimitError ||
        error instanceof DeclinedChannelRequest ||
        error instanceof UnchargedCutError ||
        error instanceof PaymentError ||
        (error instanceof UnsentSessionPreflightError &&
          error.code === SESSION_CODES.LIMIT) ||
        unaffordableSessionQuote(error);
const unsentOpeningDetails: Partial<Record<ChatErrorView['code'], string>> = {
  [SESSION_CODES.FEE_PAYER_RENT]:
    'The seller cannot open payment channels right now: its fee payer cannot pay the network rent, so the channel deposit failed. No funds moved. Choose another seller, or ask the seller to add SOL to its fee payer.',
  [SESSION_CODES.OPENING_ABSENT]:
    'The channel did not open and holds no deposit. Ask again to open a new one.',
  [SESSION_CODES.OPENING_PENDING]:
    'The channel is not ready yet. Wait a minute and ask the same seller again to use that deposit.',
  [SESSION_CODES.OPENING_RETURNED]:
    'The channel deposit was returned to the wallet. Ask again to open a channel.',
};
function unsentOpeningView(error: UnsentOpeningError): ChatErrorView {
  return {
    ...unavailable(error.code, true),
    detail:
      error.code === SESSION_CODES.FEE_PAYER_RENT && !error.proven
        ? 'The seller refused to open a payment channel: it says that its fee payer cannot pay the network rent. Your question was not sent. Choose another seller, or ask the seller to add SOL to its fee payer. The buyer checks the deposit on chain before it pays this seller again.'
        : unsentOpeningDetails[error.code],
  };
}
// Paid errors only; anything else is left to the free answer.
export function classifyPaidError(
  error: unknown,
  dispatch?: ChatRequestDispatch,
): ChatErrorView | undefined {
  if (error instanceof FreeSellerAwayError)
    return freeAwayView(error, dispatch);
  const view = paidErrorView(error, dispatch);
  if (view?.neverSent && dispatch?.asked)
    return provenRefusal(dispatch)
      ? refusedView(error, view)
      : { ...view, neverSent: false };
  return view && provenUncharged(error) ? { ...view, uncharged: true } : view;
}
function freeAwayView(
  { refusal, until }: FreeSellerAwayError,
  dispatch: ChatRequestDispatch | undefined,
): ChatErrorView | undefined {
  const view = classifyPaidError(refusal, dispatch);
  return (
    view && {
      ...view,
      status: HTTP_STATUS.serviceUnavailable,
      detail: `${view.detail ?? chatErrorReason(view.code) ?? view.code} ${FREE_CHAT_DETAILS.sellerAway}`,
      cooldownUntil: until,
    }
  );
}
const waitEnded = (error: unknown) =>
  error instanceof BuyerRoutingError ||
  error instanceof UnsentSellerBusyError ||
  error instanceof UnsentChannelPeerError;
const UNPROVEN_CLAIMS: readonly ChatErrorView['code'][] = [
  PAID_EXECUTION_CODES.INTERNAL,
  SESSION_CODES.OPENING_ABSENT,
  SESSION_CODES.OPENING_RETURNED,
  SESSION_CODES.FEE_PAYER_RENT,
  SESSION_CODES.LIMIT,
  PAID_BUYER_CODES.BALANCE_FREEING,
];
const overclaims = (error: unknown, { code }: ChatErrorView) =>
  error instanceof UnsentPausedSellerError ||
  (UNPROVEN_CLAIMS.includes(code) && !provenUncharged(error));
function refusedView(error: unknown, view: ChatErrorView): ChatErrorView {
  if (
    view.code === PAID_BUYER_CODES.UNRESOLVED ||
    view.code === BUYER_KEY_CODES.REVIEW
  )
    return { ...view, neverSent: false };
  return {
    ...(overclaims(error, view)
      ? unavailable(SESSION_CODES.REQUEST_DECLINED, false)
      : view),
    neverSent: false,
    uncharged: true,
    ...(waitEnded(error) && { repeatable: true }),
  };
}
function paidErrorView(
  error: unknown,
  dispatch?: ChatRequestDispatch,
): ChatErrorView | undefined {
  if (error instanceof SessionContextOverflow)
    return freeErrorView(
      new FreeClientError(FREE_EXECUTION_CODES.LIMIT, false),
    );
  if (error instanceof UnsentAdmissionTimeout) return freeErrorView(error);
  if (error instanceof AfterFreeDispatch) {
    const refused = provenRefusal(dispatch);
    const paid = classifyPaidError(
      error.subsequent,
      refused ? dispatch : undefined,
    );
    const view = paid ?? freeErrorView(error.subsequent);
    return {
      ...view,
      neverSent: false,
      ...((paid
        ? !dispatch?.asked && waitEnded(error.subsequent)
        : refused) && { uncharged: true }),
      repeatable: undefined,
      status:
        view.status === HTTP_STATUS.tooManyRequests
          ? HTTP_STATUS.serviceUnavailable
          : view.status,
    };
  }
  if (error instanceof UnpricedSellerError) return unpricedView(error);
  if (error instanceof StoppedSellerError)
    return {
      ...unavailable(PAID_BUYER_CODES.SELLER_STOPPED, true),
      detail: stoppedSellerMessage(minutesUntil(error.until)),
      cooldownUntil: error.until,
    };
  if (error instanceof UnsentSellerChoiceError && isChannelBlocker(error.code))
    return {
      ...unavailable(error.code, true),
      status: HTTP_STATUS.badRequest,
      detail: channelBlockerMessage(error.code),
      ...(error.priceChange && { priceChange: error.priceChange }),
    };
  if (error instanceof UnsentChannelCountError)
    return {
      ...unavailable(error.code, true),
      detail:
        'The buyer already has the most open channels its settings allow (max_channels). Use a seller with an open channel, wait for a channel to close, or raise max_channels before sending again.',
    };
  if (error instanceof UnsentChannelLimitError)
    return {
      ...unavailable(error.code, true),
      detail:
        'The available funds or spending limits cannot cover this request. Check the wallet balance, renewal budget and deposit cap before sending again.',
    };
  if (error instanceof UnsentPausedSellerError)
    return {
      ...unavailable(PAID_BUYER_CODES.SELLER_PAUSED, true),
      status: HTTP_STATUS.tooManyRequests,
      detail:
        'This seller is not taking paid questions from this buyer right now. Nothing was sent or charged. It will take them again within an hour; until then, use another seller.',
    };
  if (
    error instanceof UnsentLongRequestError &&
    error.code !== PAID_EXECUTION_CODES.TIMEOUT
  )
    return {
      ...unavailable(error.code, true),
      detail:
        'The seller did not accept a long request (more than 128 output tokens or 64 KiB of input). It may run an older Gyblos version that must be updated, have long requests turned off, or require paying in parts on a channel opened without them. Ask for 128 output tokens or fewer with a shorter input, or use another seller.',
    };
  if (error instanceof UnsentOpeningError) return unsentOpeningView(error);
  if (error instanceof UnsentChannelRequestError)
    return unavailable(error.code, true);
  if (isUnsentChannelError(error)) return unavailable(error.code, true);
  if (error instanceof DeclinedChannelRequest)
    return unavailable(error.code, false);
  const keyError = buyerApiKeyErrorView(error);
  if (keyError) return keyError;
  if (error instanceof UnsentBalanceFreeingError)
    return {
      ...unavailable(error.code, true),
      status: HTTP_STATUS.tooManyRequests,
    };
  if (error instanceof UnsentSellerBusyError && error.unreached)
    return unavailable(error.code, true);
  if (
    error instanceof BuyerRoutingError ||
    error instanceof UnsentSellerBusyError
  )
    return {
      ...unavailable(error.code, true),
      status:
        error.code === BUYER_ROUTING_CODES.BUSY
          ? HTTP_STATUS.tooManyRequests
          : error.code === BUYER_ROUTING_CODES.QUEUE_TIMEOUT
            ? HTTP_STATUS.gatewayTimeout
            : HTTP_STATUS.badRequest,
    };
  if (
    error instanceof PaymentSessionError ||
    error instanceof BatchChannelError
  )
    return unavailable(error.code, provenUnsent(error, dispatch));
  if (error instanceof InsufficientWalletBalanceError)
    return {
      code: error.code,
      status: HTTP_STATUS.paymentRequired,
      neverSent: true,
      stop: {},
      wallet: error.shortfall,
    };
  if (error instanceof PaidBuyerError) {
    if (error.code === PAID_BUYER_CODES.UNSUPPORTED)
      return {
        ...unavailable(error.code, true),
        status: HTTP_STATUS.badRequest,
      };
    if (error.code === PAID_BUYER_CODES.BUSY)
      return {
        ...unavailable(error.code, true),
        status: HTTP_STATUS.tooManyRequests,
      };
    return unavailable(error.code, true);
  }
  // Payment errors come from authorizing or reading the journal, before anything is sent.
  if (error instanceof PaymentError) return unavailable(error.code, true);
  if (isPaidTimeout(error)) return paidTimeoutView(dispatch);
  return undefined;
}

function paidTimeoutView(
  dispatch: ChatRequestDispatch | undefined,
): ChatErrorView {
  if (dispatch && !dispatch.paid)
    return {
      ...unavailable(FREE_BUYER_CODES.TIMEOUT, false),
      status: HTTP_STATUS.gatewayTimeout,
      ...(provenRefusal(dispatch) && { uncharged: true }),
    };
  return {
    ...unavailable(
      PAID_EXECUTION_CODES.TIMEOUT,
      dispatch?.dispatched === false,
    ),
    ...(provenRefusal(dispatch) && { uncharged: true }),
  };
}
