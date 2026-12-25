import type { IncomingMessage, ServerResponse } from 'node:http';

import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { chatApi, defaultChatApi, type ChatApi } from './chat-api';
import { replyError } from './chat-errors';
import { FREE_BUYER, FREE_BUYER_CODES } from './constants';
import type { createDesktopApi } from './desktop-api';
import { FreeBuyerError } from './free-chat';
import { OversizedRequest } from './free-chat-error';
import { queuedRequest } from './queued-cancellation';

function isJson(request: IncomingMessage) {
  const type = request.headers['content-type']?.split(';')[0]?.trim();
  return type?.toLowerCase() === FREE_BUYER.contentType;
}
function declaredTooLarge(request: IncomingMessage) {
  const length = Number(request.headers['content-length']);
  return Number.isFinite(length) && length > BATCH_CHANNEL.requestBytes;
}
function admit(
  request: IncomingMessage,
  response: ServerResponse,
  full: boolean,
  desktopApi?: ChatApi,
): ChatApi | undefined {
  const local = request.headers.origin === undefined;
  const api = desktopApi ?? chatApi(request.url);
  const code =
    !api || request.method !== 'POST' || !local || !isJson(request)
      ? FREE_BUYER_CODES.INVALID
      : declaredTooLarge(request)
        ? FREE_BUYER_CODES.TOO_LARGE
        : full
          ? FREE_BUYER_CODES.BUSY
          : undefined;
  if (code === undefined) return api;
  if (code === FREE_BUYER_CODES.BUSY)
    response.setHeader(FREE_BUYER.retryAfterHeader, '1');
  replyError(
    response,
    code === FREE_BUYER_CODES.TOO_LARGE
      ? new OversizedRequest()
      : new FreeBuyerError(code),
    undefined,
    api,
  );
  return undefined;
}
export function admitChat(
  request: IncomingMessage,
  response: ServerResponse,
  desktop: ReturnType<typeof createDesktopApi>,
  owner: boolean,
  full: boolean,
) {
  const channelRoute =
    request.url?.split('?')[0] === BUYER_API.CHANNEL_CHAT_PATH;
  const localApi = desktop.accepts(request, isJson(request))
    ? defaultChatApi
    : undefined;
  const ownerChat = Boolean(owner && localApi);
  const selectedSellerAllowed = ownerChat && channelRoute;
  const cancellation = ownerChat
    ? queuedRequest(request, desktop.pending, desktop.onSellerWait)
    : undefined;
  if (
    (channelRoute && !selectedSellerAllowed) ||
    (cancellation && desktop.pending.has(cancellation.id))
  ) {
    replyError(response, new FreeBuyerError(FREE_BUYER_CODES.INVALID));
    return;
  }
  const api = admit(request, response, full, localApi);
  return api && { api, selectedSellerAllowed, cancellation };
}
