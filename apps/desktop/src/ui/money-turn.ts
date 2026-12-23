import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { CHAT_FAILURE } from '../constants';
import { MONEY_COPY } from '../money-copy';
import { NEVER_SENT_REASON } from '../never-sent';
import type { ChatMessage } from './chat-state';

export const MONEY_TURN_ACTION = {
  CHANNELS: 'channels',
  SELLERS: 'sellers',
  EDIT: 'edit',
} as const;
export type MoneyTurnAction =
  (typeof MONEY_TURN_ACTION)[keyof typeof MONEY_TURN_ACTION];
export type MoneyTurnView = {
  text: string;
  actions: readonly MoneyTurnAction[];
};

export function moneyTurn(
  {
    failureReason,
    model,
    text,
  }: Pick<ChatMessage, 'failureReason' | 'model' | 'text'>,
  charged = false,
): MoneyTurnView | undefined {
  if (model.free) return undefined;
  const { CHANNELS, SELLERS, EDIT } = MONEY_TURN_ACTION;
  switch (failureReason) {
    case SESSION_CODES.STATUS_UNKNOWN:
      return { text: MONEY_COPY.unconfirmed, actions: [CHANNELS, SELLERS] };
    case NEVER_SENT_REASON.NOT_PREPARED:
      return { text: MONEY_COPY.notPrepared, actions: [CHANNELS, EDIT] };
    case undefined:
    case CHAT_FAILURE.INTERRUPTED:
      return text || charged
        ? undefined
        : { text: MONEY_COPY.noAnswer, actions: [CHANNELS] };
    default:
      return undefined;
  }
}
