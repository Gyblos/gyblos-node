// Host validation precedes credential classification; only the operator may manage delegated keys.
import type { IncomingMessage, ServerResponse } from 'node:http';

import { HTTP_STATUS } from '@gyblos/config';
import type { BuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import { acceptLoopbackHost } from '@gyblos/runtime/loopback-host';

import { handleBuyerApiKeys } from './api-key-http';
import { chatErrorReason } from './chat-error-reason';
import { FREE_BUYER, PAID_BUYER, PAID_BUYER_CODES } from './constants';
import type { BuyerSessionAccess } from './free-http';
import { buyerBearer } from './paid-token';

export function buyerApiCaller(
  authorize: ((request: IncomingMessage) => boolean) | undefined,
  apiKeys: BuyerApiKeys | undefined,
  policy: BuyerApiPolicy | undefined,
  sessionAccess?: BuyerSessionAccess,
) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    const caller = acceptBuyerCaller(request, response, authorize, apiKeys);
    if (!caller) return undefined;
    const recovery =
      caller.owner &&
      (request.url === BUYER_API.RECONCILE_POOL_PATH ||
        (request.method === 'GET' && request.url === BUYER_API.STATUS_PATH));
    if (
      sessionAccess &&
      !recovery &&
      !(await sessionAccess.check().catch(() => false))
    )
      return refuseCaller(response);
    if (
      await handleBuyerApiKeys(
        request,
        response,
        apiKeys,
        caller.owner,
        policy,
        sessionAccess,
      )
    )
      return undefined;
    return caller;
  };
}

export function acceptBuyerCaller(
  request: IncomingMessage,
  response: ServerResponse,
  authorize: ((request: IncomingMessage) => boolean) | undefined,
  apiKeys: BuyerApiKeys | undefined,
) {
  if (!acceptLoopbackHost(request, response)) return undefined;
  const owner = authorize?.(request) ?? false;
  const keyId = owner ? undefined : apiKeys?.authenticate(buyerBearer(request));
  if (owner || keyId !== undefined) return { owner, keyId };
  return refuseCaller(response);
}

function refuseCaller(response: ServerResponse) {
  response.shouldKeepAlive = false;
  const code = PAID_BUYER_CODES.UNAUTHORIZED;
  response
    .writeHead(HTTP_STATUS.unauthorized, {
      'content-type': 'application/json',
      'www-authenticate': PAID_BUYER.authScheme,
      [FREE_BUYER.noRetryHeader]: 'false',
    })
    .end(
      JSON.stringify({
        error: {
          message: chatErrorReason(code) ?? code,
          type: FREE_BUYER.errorType,
          param: null,
          code,
        },
      }),
    );
  return undefined;
}
