import type { ServerResponse } from 'node:http';

import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { chatApi, defaultChatApi } from '../chat-api';
import {
  GATEWAY_HEADERS,
  GATEWAY_REPLIES,
  type GatewayCode,
} from './constants';

export function replyGatewayError(
  response: ServerResponse,
  code: GatewayCode,
  path?: string,
) {
  if (response.destroyed || response.writableEnded) return;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const policy = GATEWAY_REPLIES[code];
  const api = chatApi(path) ?? defaultChatApi;
  const status =
    api.errorStatus?.(policy.status, policy.neverSent) ?? policy.status;
  const headers: Record<string, string> = {
    'content-type': GATEWAY_HEADERS.contentType,
    'cache-control': GATEWAY_HEADERS.cacheControl,
  };
  if (policy.noRetry) headers[GATEWAY_HEADERS.noRetry] = 'false';
  if (policy.retryAfterSeconds !== undefined)
    headers[GATEWAY_HEADERS.retryAfter] = String(policy.retryAfterSeconds);
  if (policy.close) response.shouldKeepAlive = false;
  response.writeHead(status, headers).end(
    JSON.stringify(
      api.error({
        code,
        status,
        neverSent: policy.neverSent,
        message: code,
        param: null,
        extra: { [BUYER_API.NEVER_SENT_FIELD]: policy.neverSent },
      }),
    ),
  );
}
