import { UNVERIFIED_SELLER_MESSAGE } from '@gyblos/node/buyer-channel-message';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { CHAT_FAILURE, RESPONSE_COST_UNIT } from '../constants';
import { MONEY_COPY } from '../money-copy';
import {
  isNeverSentReason,
  NEVER_SENT_REASON,
  type NeverSentReason,
} from '../never-sent';
import type { ChatMessage } from './chat-state';

export const MONEY_TURN_ACTION = {
  CHANNELS: 'channels',
  SELLERS: 'sellers',
  EDIT: 'edit',
  MODEL: 'model',
  REVIEW: 'review',
  BILLING: 'billing',
} as const;
export type MoneyTurnAction =
  (typeof MONEY_TURN_ACTION)[keyof typeof MONEY_TURN_ACTION];
export type MoneyTurnView = {
  text: string;
  actions: readonly MoneyTurnAction[];
};

const { CHANNELS, SELLERS, EDIT, MODEL, REVIEW, BILLING } = MONEY_TURN_ACTION;
const STOPPED: Partial<Record<NeverSentReason, MoneyTurnView>> = {
  [NEVER_SENT_REASON.CHOOSE_AGAIN]: {
    text: MONEY_COPY.chooseAgain,
    actions: [MODEL],
  },
  [NEVER_SENT_REASON.MODEL_UNAVAILABLE]: {
    text: MONEY_COPY.modelUnavailable,
    actions: [MODEL],
  },
  [NEVER_SENT_REASON.PAYMENT_CHECKING]: {
    text: MONEY_COPY.paymentChecking,
    actions: [REVIEW],
  },
  [NEVER_SENT_REASON.PAID_OFF]: {
    text: MONEY_COPY.paidOff,
    actions: [BILLING, MODEL],
  },
  [NEVER_SENT_REASON.SELLER_UNVERIFIED]: {
    text: UNVERIFIED_SELLER_MESSAGE,
    actions: [EDIT],
  },
  [NEVER_SENT_REASON.RESTART_APP]: {
    text: MONEY_COPY.restartApp,
    actions: [],
  },
};

function unansweredTurn(
  cost: NonNullable<ChatMessage['metrics']>['cost'] | undefined,
): MoneyTurnView | undefined {
  if (!cost) return { text: MONEY_COPY.noAnswer, actions: [CHANNELS] };
  return cost.unit === RESPONSE_COST_UNIT.USDC && cost.amount !== '0'
    ? { text: MONEY_COPY.charged(cost.amount), actions: [EDIT] }
    : undefined;
}

export function moneyTurn({
  failureReason,
  model,
  text,
  metrics,
}: Pick<ChatMessage, 'failureReason' | 'model' | 'text' | 'metrics'>):
  MoneyTurnView | undefined {
  if (failureReason === CHAT_FAILURE.WELCOME_CREDIT)
    return {
      text: text ? MONEY_COPY.creditCut : MONEY_COPY.creditNoAnswer,
      actions: [EDIT, SELLERS],
    };
  const stopped = isNeverSentReason(failureReason) && STOPPED[failureReason];
  if (stopped) return stopped;
  if (model.free) return undefined;
  switch (failureReason) {
    case SESSION_CODES.STATUS_UNKNOWN:
      return { text: MONEY_COPY.unconfirmed, actions: [CHANNELS, SELLERS] };
    case NEVER_SENT_REASON.NOT_PREPARED:
      return { text: MONEY_COPY.notPrepared, actions: [CHANNELS, EDIT] };
    case undefined:
    case CHAT_FAILURE.INTERRUPTED:
    case CHAT_FAILURE.FREE_DAILY_CAP:
    case CHAT_FAILURE.FREE_BUYER_CAP:
      return text ? undefined : unansweredTurn(metrics?.cost);
    default:
      return undefined;
  }
}
