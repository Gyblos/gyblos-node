import type { ServerResponse } from 'node:http';

import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { chatApi, defaultChatApi } from '../chat-api';
import { CHAT_ROUTES, PAID_BUYER } from '../constants';
import { portalEvent } from '../portal-diagnostics';
import {
  PORTAL_CODES,
  PORTAL_DIAGNOSTICS,
  PORTAL_HEADERS,
  PORTAL_REPLIES,
  type PortalCode,
} from './constants';

export function replyPortalError(
  response: ServerResponse,
  code: PortalCode,
  path?: string,
  retrySeconds?: number,
) {
  const policy = PORTAL_REPLIES[code];
  const api =
    chatApi(path === CHAT_ROUTES.countTokens ? CHAT_ROUTES.messages : path) ??
    defaultChatApi;
  const status =
    api.errorStatus?.(policy.status, policy.neverSent) ?? policy.status;
  const relay =
    code === PORTAL_CODES.UPSTREAM_FAILED ||
    code === PORTAL_CODES.UPSTREAM_TIMEOUT;
  portalEvent(
    response,
    relay
      ? PORTAL_DIAGNOSTICS.phases.relay
      : PORTAL_DIAGNOSTICS.phases.admission,
    code,
    status,
  );
  if (response.destroyed || response.writableEnded) return;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const headers: Record<string, string> = {
    'content-type': PORTAL_HEADERS.contentType,
    'cache-control': PORTAL_HEADERS.cacheControl,
  };
  if (policy.noRetry) headers[PORTAL_HEADERS.noRetry] = 'false';
  if (policy.retryAfterSeconds !== undefined)
    headers[PORTAL_HEADERS.retryAfter] = String(
      retrySeconds ?? policy.retryAfterSeconds,
    );
  if (code === PORTAL_CODES.UNAUTHORIZED)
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
