import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  BuyerSessionRequired,
  CreditTurnFailure,
  DesktopBuyerFailure,
} from './buyer-error';
import type { ChannelSettings } from './channel-settings';
import {
  CHAT_FAILURE,
  chatFailureReason,
  isUnchargedFailure,
  type ChatFailureReason,
} from './constants';
import { NEVER_SENT_REASON } from './never-sent';
import { LegacyPaymentReview } from './x402-budget';
import { PaidSellerLimitError, StaleSellerOffer } from './x402-model';
import { buyerStartupAction, X402_ACTION } from './x402/constants';

function exhaustedChannel(
  error: DesktopBuyerFailure,
  channels: ChannelSettings | undefined,
  automatic: boolean,
) {
  if (!error.neverSent) return undefined;
  if (error.code === SESSION_CODES.REPLACEMENT_REQUIRED)
    return !automatic
      ? undefined
      : channels?.whenExhausted === CHANNEL_WHEN_EXHAUSTED.ASK
        ? CHAT_FAILURE.CHANNEL_ASK
        : channels?.whenExhausted === CHANNEL_WHEN_EXHAUSTED.STOP
          ? CHAT_FAILURE.CHANNEL_STOP
          : undefined;
  return error.code === SESSION_CODES.LIMIT &&
    channels?.whenExhausted === CHANNEL_WHEN_EXHAUSTED.CONTINUE
    ? CHAT_FAILURE.CONTINUE_LIMIT
    : undefined;
}
export function exhaustedSeller(failure: object, seller: string | undefined) {
  if (!seller || !('failureReason' in failure)) return {};
  const reason = failure.failureReason;
  return reason === CHAT_FAILURE.CHANNEL_ASK ||
    reason === CHAT_FAILURE.CHANNEL_STOP ||
    reason === CHAT_FAILURE.CONTINUE_LIMIT
    ? { seller }
    : {};
}
function actionError(action: unknown, blocked: boolean, error: unknown) {
  if (error instanceof LegacyPaymentReview)
    return 'This older payment has no request reference. Contact support to review it before spending again.';
  if (blocked && action === X402_ACTION.REVIEW)
    return 'The payment could not be confirmed yet. Check again after the channel settles.';
  if (blocked)
    return 'Spending status needs review. Further messages are blocked.';
  if (error instanceof PaidSellerLimitError) return error.message;
  if (error instanceof BuyerSessionRequired) return error.message;
  if (buyerStartupAction(action))
    return 'Unable to start the local buyer. Check its configuration or try again.';
  if (action === X402_ACTION.AUTHORIZE)
    return 'Budget not authorized. It must cover the maximum cost of one response.';
  if (action === X402_ACTION.SEND) {
    if (!(error instanceof DesktopBuyerFailure))
      return 'Response unavailable. The request was not retried.';
    return isUnchargedFailure(error.code)
      ? error.message
      : `${error.message} The request was not retried.`;
  }
  return 'The action could not complete.';
}
function isFreeRefusal(code: DesktopBuyerFailure['code']) {
  return (
    code === CHAT_FAILURE.FREE_LIMIT ||
    code === CHAT_FAILURE.FREE_DAILY_CAP ||
    code === CHAT_FAILURE.FREE_BUYER_CAP
  );
}
function unsentReason({ reason, code }: DesktopBuyerFailure) {
  return reason ?? chatFailureReason(code) ?? CHAT_FAILURE.NOT_SENT;
}
export function actionFailure(
  action: unknown,
  blocked: boolean,
  error: unknown,
  channels?: ChannelSettings,
  automatic = true,
): { error?: string; failureReason?: ChatFailureReason } {
  if (error instanceof CreditTurnFailure)
    return {
      ...actionFailure(action, blocked, error.cause, channels, automatic),
      failureReason: CHAT_FAILURE.WELCOME_CREDIT,
    };
  const failure = { error: actionError(action, blocked, error) };
  if (action !== X402_ACTION.SEND) return failure;
  if (error instanceof StaleSellerOffer)
    return { ...failure, failureReason: CHAT_FAILURE.STALE_OFFER };
  if (error instanceof PaidSellerLimitError && error.reason)
    return { ...failure, failureReason: error.reason };
  if (
    error instanceof PaidSellerLimitError ||
    error instanceof BuyerSessionRequired
  )
    return { ...failure, failureReason: NEVER_SENT_REASON.REQUEST_REFUSED };
  if (!(error instanceof DesktopBuyerFailure)) return failure;
  if (error.code === CHAT_FAILURE.KEY_REVIEW)
    return {
      ...failure,
      failureReason: error.neverSent
        ? CHAT_FAILURE.KEY_REVIEW_NOT_SENT
        : CHAT_FAILURE.KEY_REVIEW,
    };
  if (blocked)
    return error.neverSent
      ? { ...failure, failureReason: unsentReason(error) }
      : failure;
  const exhausted = exhaustedChannel(error, channels, automatic);
  if (exhausted) return { ...failure, failureReason: exhausted };
  if (
    isUnchargedFailure(error.code) ||
    (!error.neverSent && isFreeRefusal(error.code))
  )
    return { ...failure, failureReason: error.code };
  if (error.neverSent)
    return {
      ...(error.code !== CHAT_FAILURE.NOT_SENT && failure),
      failureReason: unsentReason(error),
    };
  return failure;
}
