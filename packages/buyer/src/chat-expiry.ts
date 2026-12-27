import type { IncomingMessage, ServerResponse } from 'node:http';

import { ROUTES } from '@gyblos/config';

import { type ChatApi } from './chat-api';
import { replyError, type ChatErrorClassifier } from './chat-errors';
import { CHAT_ROUTES, FREE_BUYER_CODES, PAID_BUYER } from './constants';
import { FreeBuyerError } from './free-chat';
import { UnsentAdmissionTimeout } from './free-chat-error';
import type { ChatStreamFormat } from './free-sse';
import type { scheduledExecutors } from './queued-cancellation';
import { WAITING_SIGNAL } from './waiting-signal';

function expireRequest(
  request: IncomingMessage,
  response: ServerResponse,
  cancel: () => void,
  reply: () => void,
) {
  cancel();
  response.shouldKeepAlive = false;
  reply();
  if (response.writableEnded) response.once('close', () => request.destroy());
  else {
    request.destroy();
    response.destroy();
  }
}
export function streamFormat(
  api: ChatApi,
  model: string,
  request: IncomingMessage,
) {
  const observed =
    request.headers[PAID_BUYER.observationHeader] ===
    PAID_BUYER.observationValue;
  const path = request.url?.split('?')[0];
  const comments =
    !observed && (path === ROUTES.inference || path === CHAT_ROUTES.messages);
  return {
    ...api.stream(model, observed),
    ...(comments && { waiting: () => WAITING_SIGNAL.comment }),
  };
}
export function expireChat(
  request: IncomingMessage,
  response: ServerResponse,
  scoped: ReturnType<typeof scheduledExecutors>,
  classify: ChatErrorClassifier | undefined,
  api: ChatApi,
  format: ChatStreamFormat | undefined,
  cancel: () => void,
) {
  expireRequest(request, response, cancel, () =>
    replyError(
      response,
      scoped.queued()
        ? new UnsentAdmissionTimeout()
        : new FreeBuyerError(FREE_BUYER_CODES.TIMEOUT),
      classify,
      api,
      format,
      scoped.dispatch,
    ),
  );
}
