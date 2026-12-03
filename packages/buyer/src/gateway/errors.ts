import type { ServerResponse } from 'node:http';

import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { chatApi, defaultChatApi } from '../chat-api';
import { CHAT_ROUTES, PAID_BUYER } from '../constants';
import { gatewayEvent } from '../gateway-diagnostics';
import {
  GATEWAY_CODES,
  GATEWAY_DIAGNOSTICS,
  GATEWAY_HEADERS,
  GATEWAY_REPLIES,
  type GatewayCode,
} from './constants';

export function replyGatewayError(
  response: ServerResponse,
  code: GatewayCode,
  path?: string,
  retrySeconds?: number,
) {
  const policy = GATEWAY_REPLIES[code];
  const api =
    chatApi(path === CHAT_ROUTES.countTokens ? CHAT_ROUTES.messages : path) ??
    defaultChatApi;
  const status =
    api.errorStatus?.(policy.status, policy.neverSent) ?? policy.status;
  const relay =
    code === GATEWAY_CODES.UPSTREAM_FAILED ||
    code === GATEWAY_CODES.UPSTREAM_TIMEOUT;
  gatewayEvent(
    response,
    relay
      ? GATEWAY_DIAGNOSTICS.phases.relay
      : GATEWAY_DIAGNOSTICS.phases.admission,
    code,
    status,
  );
  if (response.destroyed || response.writableEnded) return;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const headers: Record<string, string> = {
    'content-type': GATEWAY_HEADERS.contentType,
    'cache-control': GATEWAY_HEADERS.cacheControl,
  };
  if (policy.noRetry) headers[GATEWAY_HEADERS.noRetry] = 'false';
  if (policy.retryAfterSeconds !== undefined)
    headers[GATEWAY_HEADERS.retryAfter] = String(
      retrySeconds ?? policy.retryAfterSeconds,
    );
  if (code === GATEWAY_CODES.UNAUTHORIZED)
    headers['www-authenticate'] = PAID_BUYER.authScheme;
  response.shouldKeepAlive = false;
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
