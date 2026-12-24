import { PAYMENT_METHOD } from '../constants';
import type { ChatMessage, ChatSession, TurnTiming } from './chat-state';
import { TURN_ACTIVITY } from './constants';

export const waitingText = ({ sellerBusy }: TurnTiming) =>
  sellerBusy ? TURN_ACTIVITY.SELLER_BUSY : TURN_ACTIVITY.WAITING;

function updateAnswer(
  session: ChatSession,
  id: string,
  update: (message: ChatMessage) => ChatMessage,
): ChatSession {
  return {
    ...session,
    messages: session.messages.map((message) =>
      message.id === `${id}-assistant` &&
      message.paymentMethod === PAYMENT_METHOD.USDC
        ? update(message)
        : message,
    ),
  };
}

export function appendPaidText(
  session: ChatSession,
  id: string,
  text: string,
  at: () => number,
) {
  return updateAnswer(session, id, (message) => ({
    ...message,
    text: message.text + text,
    ...(message.activity &&
      message.activity.first === undefined && {
        activity: { ...message.activity, first: at() },
      }),
  }));
}

export function markSellerBusy(
  session: ChatSession,
  id: string,
  sellerBusy: boolean,
) {
  return updateAnswer(session, id, (message) =>
    message.activity
      ? { ...message, activity: { ...message.activity, sellerBusy } }
      : message,
  );
}
