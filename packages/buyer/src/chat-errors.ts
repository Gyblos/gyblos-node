// How the local endpoint answers a failure: the status, whether a client may retry (only when the prompt
// certainly never left this process), Retry-After while sellers cool down, and the body in each API's
// shape. A stream that already started gets an error event instead.
import type { ServerResponse } from 'node:http';

import { HTTP_STATUS, UNITS } from '@gyblos/config';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import type { PriceGuardResult } from '@gyblos/core/price-guard';
import { DiscoveryError } from '@gyblos/discovery-http';
import type { WalletBalanceShortfall } from '@gyblos/node/buyer-paid-error';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import {
  FreeExecutionError,
  type FreeExecutionStop,
} from '@gyblos/protocol/free-execution';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { buyerApiKeyErrorView } from './api-key-http';
import { defaultChatApi, type ChatApi } from './chat-api';
import { chatErrorReason } from './chat-error-reason';
import { FREE_BUYER, FREE_BUYER_CODES, FREE_CHAT_DETAILS } from './constants';
import { sellerContextFull } from './context-full';
import { FreeBuyerError } from './free-chat';
import { OversizedRequest, UnsentAdmissionTimeout } from './free-chat-error';
import { FreeSelectionFailure } from './free-execution';
import {
  replyFreeSseError,
  type ChatErrorCode,
  type ChatPayment,
  type ChatStreamFormat,
} from './free-sse';
import { provenRefusal, type ChatRequestDispatch } from './model-routes';
import { priceChangeWire } from './price-change-wire';
import { limitReached } from './seller-limit';
import { slowSellerMessage } from './slow-seller';

// How an error is answered: its code and status, whether the prompt certainly never left this
// process (only then may a client retry), and the stop and payment it carries.
export interface ChatErrorView {
  code: ChatErrorCode;
  status: number;
  neverSent: boolean;
  uncharged?: true;
  repeatable?: true;
  stop: FreeExecutionStop;
  detail?: string;
  param?: string | null;
  cooldownUntil?: number;
  payment?: ChatPayment;
  wallet?: WalletBalanceShortfall;
  priceChange?: PriceGuardResult;
}
// Answers the errors of another executor (the paid one); undefined leaves the free answer.
export type ChatErrorClassifier = (
  error: unknown,
  dispatch?: ChatRequestDispatch,
) => ChatErrorView | undefined;
// True only when the prompt certainly never left this process; anything else may have been sent.
function neverSent(error: unknown) {
  if (error instanceof UnsentAdmissionTimeout) return true;
  if (error instanceof FreeClientError) return !error.sent && !error.remote;
  if (error instanceof FreeExecutionError) return !error.remote;
  if (error instanceof FreeBuyerError)
    return error.code !== FREE_BUYER_CODES.TIMEOUT;
  return error instanceof FreeSelectionFailure;
}
function errorStatus(error: unknown, code: string) {
  if (code === FREE_BUYER_CODES.CANCELLED) return HTTP_STATUS.badRequest;
  if (code === FREE_BUYER_CODES.INVALID) return HTTP_STATUS.badRequest;
  if (error instanceof OversizedRequest) return HTTP_STATUS.badRequest;
  if (code === FREE_BUYER_CODES.TOO_LARGE) return HTTP_STATUS.payloadTooLarge;
  if (code === FREE_EXECUTION_CODES.LIMIT) return HTTP_STATUS.badRequest;
  if (
    code === FREE_BUYER_CODES.BUSY ||
    code === SELLER_SELECTION_CODES.RATE_LIMITED
  )
    return HTTP_STATUS.tooManyRequests;
  if (code === FREE_BUYER_CODES.TIMEOUT) return HTTP_STATUS.gatewayTimeout;
  if (code === FREE_BUYER_CODES.MODEL) return HTTP_STATUS.notFound;
  if (
    error instanceof FreeClientError ||
    error instanceof FreeExecutionError ||
    error instanceof FreeBuyerError ||
    error instanceof FreeSelectionFailure
  )
    return HTTP_STATUS.serviceUnavailable;
  return HTTP_STATUS.internalServerError;
}
export function freeErrorView(error: unknown): ChatErrorView {
  const keyError = buyerApiKeyErrorView(error);
  if (keyError) return keyError;
  const known =
    error instanceof FreeClientError ||
    error instanceof FreeExecutionError ||
    error instanceof FreeBuyerError;
  const selected =
    error instanceof FreeSelectionFailure ? error.decision : undefined;
  const code = known
    ? error.code
    : (selected?.code ?? FREE_BUYER_CODES.INTERNAL);
  return {
    code,
    status: errorStatus(error, code),
    neverSent: neverSent(error),
    stop:
      error instanceof FreeClientError || error instanceof FreeExecutionError
        ? error
        : {},
    detail:
      error instanceof FreeBuyerError || error instanceof FreeSelectionFailure
        ? error.detail
        : undefined,
    param: error instanceof FreeBuyerError ? error.param : null,
    cooldownUntil:
      selected && 'cooldownUntil' in selected
        ? selected.cooldownUntil
        : error instanceof FreeSelectionFailure
          ? error.retryAt
          : undefined,
  };
}
function indexErrorView(
  error: unknown,
  dispatch: ChatRequestDispatch | undefined,
): ChatErrorView | undefined {
  if (!(error instanceof DiscoveryError)) return undefined;
  return {
    ...freeErrorView(new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE)),
    neverSent: dispatch?.dispatched === false,
  };
}
// Seconds until a cooling seller may be tried again, for Retry-After, which SDKs honor when retrying.
const secondsUntil = (time: number) =>
  Math.max(1, Math.ceil((time - Date.now()) / UNITS.millisecondsPerSecond));
const retryAllowed = (view: ChatErrorView) =>
  (view.neverSent || view.repeatable === true) &&
  view.code !== BUYER_KEY_CODES.REVIEW;
const retrySeconds = (view: ChatErrorView) =>
  retryAllowed(view) && view.cooldownUntil !== undefined
    ? secondsUntil(view.cooldownUntil)
    : undefined;
function unverifiedView(
  view: ChatErrorView,
  dispatch: ChatRequestDispatch | undefined,
): ChatErrorView {
  if (view.code !== SELLER_SELECTION_CODES.UNVERIFIED) return view;
  return view.neverSent && !dispatch?.asked
    ? { ...view, uncharged: true }
    : { ...view, code: SELLER_SELECTION_CODES.NO_CANDIDATES };
}
export const chatErrorView = (
  error: unknown,
  classify?: ChatErrorClassifier,
  dispatch?: ChatRequestDispatch,
): ChatErrorView => {
  const classified = classify?.(error, dispatch);
  const view = unverifiedView(
    classified ?? indexErrorView(error, dispatch) ?? freeErrorView(error),
    dispatch,
  );
  if (!dispatch?.asked) return view;
  return {
    ...view,
    neverSent: false,
    ...(!classified && provenRefusal(dispatch) && { uncharged: true }),
  };
};
export function chatErrorMessage(
  view: ChatErrorView,
  retry = retrySeconds(view),
) {
  return (
    view.detail ||
    slowSellerMessage(view.stop) ||
    (retry !== undefined
      ? view.code === SELLER_SELECTION_CODES.RATE_LIMITED
        ? limitReached(retry)
        : FREE_CHAT_DETAILS.coolingDown(retry)
      : (chatErrorReason(view.code, view.uncharged && !view.neverSent) ??
        view.code))
  );
}
export function replyError(
  response: ServerResponse,
  error: unknown,
  classify?: ChatErrorClassifier,
  api: ChatApi = defaultChatApi,
  stream?: ChatStreamFormat,
  dispatch?: ChatRequestDispatch,
) {
  if (response.destroyed || response.writableEnded) return;
  // A body cut off mid-stream leaves unread bytes, so the connection cannot be reused.
  if (
    error instanceof FreeBuyerError &&
    error.code === FREE_BUYER_CODES.TOO_LARGE
  )
    response.shouldKeepAlive = false;
  const view = chatErrorView(error, classify, dispatch);
  const { code, stop } = view;
  if (response.headersSent) {
    if (stream) replyFreeSseError(response, stream, code, stop, view.payment);
    else response.destroy();
    return;
  }
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  const mayRetry = retryAllowed(view);
  const status = api.errorStatus?.(view.status, mayRetry) ?? view.status;
  // OpenAI and Anthropic SDKs retry 408/409/429/5xx by default; a resend after a possible send would
  // repeat the prompt, possibly to another seller. Only local BUSY and unsent unavailability stay retryable.
  const callerFault = status < HTTP_STATUS.internalServerError;
  if (status !== HTTP_STATUS.tooManyRequests && (callerFault || !mayRetry))
    headers[FREE_BUYER.noRetryHeader] = 'false';
  const retry = retrySeconds(view);
  if (retry !== undefined) headers[FREE_BUYER.retryAfterHeader] = String(retry);
  response.writeHead(status, headers).end(
    JSON.stringify(
      api.error({
        code,
        status,
        neverSent: view.neverSent,
        repeatable: view.repeatable,
        message: chatErrorMessage(view, retry),
        param: view.param ?? null,
        // Delivered usage only exists mid-stream, so a JSON error carries the reason alone.
        extra: {
          [BUYER_API.NEVER_SENT_FIELD]: view.neverSent,
          ...(view.uncharged && { [BUYER_API.UNCHARGED_FIELD]: true }),
          ...(view.wallet
            ? {
                required_atomic: view.wallet.required_atomic,
                balance_atomic: view.wallet.balance_atomic,
                network: view.wallet.network,
                mint: view.wallet.mint,
                deposit_address: view.wallet.deposit_address,
              }
            : {}),
          ...(stop.reason ? { reason: stop.reason } : {}),
          ...(view.cooldownUntil !== undefined
            ? { cooldownUntil: view.cooldownUntil }
            : {}),
          ...(view.priceChange
            ? { price_change: priceChangeWire(view.priceChange) }
            : {}),
        },
        payment: view.payment,
        ...(sellerContextFull(view) || error instanceof OversizedRequest
          ? { contextFull: true }
          : {}),
      }),
    ),
  );
}
// Browsers can send "simple" cross-site POSTs only as form or text bodies; requiring JSON forces a
// preflight, which is refused, on top of the Origin rejection.
export function replyJson(response: ServerResponse, body: unknown) {
  if (response.destroyed || response.writableEnded) return;
  response
    .writeHead(HTTP_STATUS.ok, { 'content-type': 'application/json' })
    .end(JSON.stringify(body));
}
