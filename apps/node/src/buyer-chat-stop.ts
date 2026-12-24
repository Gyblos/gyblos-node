import type { ChatTurnResult } from '@gyblos/buyer/chat-cli-turn';
import { CHAT_TURN_STATUSES } from '@gyblos/buyer/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { EXIT } from './constants';

export type StopAnswer = () => boolean;

export function interruptibleTurn(
  interrupt: AbortSignal | undefined,
  stop: StopAnswer | undefined,
) {
  const cut = new AbortController();
  let stopped = false;
  const interrupted = () => {
    stopped = stop?.() ?? false;
    if (!stopped) cut.abort();
  };
  interrupt?.addEventListener('abort', interrupted, { once: true });
  if (interrupt?.aborted) cut.abort();
  return {
    signal: cut.signal,
    stopped: () => stopped,
    close: () => interrupt?.removeEventListener('abort', interrupted),
  };
}

export const provenDecline = ({
  code,
  uncharged,
}: Pick<ChatTurnResult, 'code' | 'uncharged'>) =>
  uncharged === true && code === SESSION_CODES.REQUEST_DECLINED;

export function stoppedText(result: ChatTurnResult) {
  if (result.status === CHAT_TURN_STATUSES.COMPLETE)
    return 'Stopped. You pay for the text you received.';
  return provenDecline(result) ? 'Stopped. Nothing was charged.' : undefined;
}

export function interruptedTwice(interrupt: () => void) {
  let interrupted = false;
  return () => {
    if (interrupted) process.exit(EXIT.interrupted);
    interrupted = true;
    interrupt();
  };
}
