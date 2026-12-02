import type { IncomingMessage } from 'node:http';

import { BUYER_API_KEYS } from '@gyblos/protocol/buyer-api-keys';
import { FREE_EXECUTION } from '@gyblos/protocol/constants';

import { PAID_BUYER } from './constants';
import {
  GATEWAY_CODES,
  GATEWAY_ROUTES,
  type GatewayCode,
} from './gateway/constants';
import { buyerBearer } from './paid-token';

export function gatewayRoute(request: IncomingMessage) {
  const path = request.url?.split('?', 1)[0];
  return GATEWAY_ROUTES.find(
    (route) => request.method === route.method && route.path === path,
  );
}

export function gatewayCredential(request: IncomingMessage) {
  let count = 0;
  for (let i = 0; i < request.rawHeaders.length; i += 2) {
    const name = request.rawHeaders[i]?.toLowerCase();
    if (name === 'authorization' || name === PAID_BUYER.apiKeyHeader) count++;
  }
  const key = count === 1 ? buyerBearer(request) : undefined;
  return key && BUYER_API_KEYS.TOKEN_PATTERN.test(key) ? key : undefined;
}

export function bodyCapacity(request: IncomingMessage) {
  return request.headers['transfer-encoding']
    ? FREE_EXECUTION.requestBytes
    : Number(request.headers['content-length'] ?? 0);
}

export function gatewayBody(
  request: IncomingMessage,
  timeoutMs: number,
  proceed?: () => void,
): Promise<Buffer | GatewayCode> {
  const capacity = bodyCapacity(request);
  if (capacity > FREE_EXECUTION.requestBytes)
    return Promise.resolve(GATEWAY_CODES.REQUEST_TOO_LARGE);
  proceed?.();
  return new Promise((resolve) => {
    const storage = Buffer.alloc(capacity);
    let size = 0;
    const timer = setTimeout(
      () => finish(GATEWAY_CODES.REQUEST_TIMEOUT),
      timeoutMs,
    );
    function finish(result: Buffer | GatewayCode) {
      clearTimeout(timer);
      request.pause();
      request.off('data', data);
      request.off('end', end);
      request.off('close', closed);
      resolve(result);
    }
    function data(bytes: Buffer) {
      size += bytes.length;
      if (size > capacity) finish(GATEWAY_CODES.REQUEST_TOO_LARGE);
      else bytes.copy(storage, size - bytes.length);
    }
    function end() {
      finish(storage.subarray(0, size));
    }
    function closed() {
      finish(GATEWAY_CODES.REQUEST_TIMEOUT);
    }
    request.on('data', data).once('end', end).once('close', closed);
  });
}
