import {
  BUYER_AUTH_ERRORS as ERROR,
  BUYER_AUTH_LIMITS as LIMIT,
  type BuyerAuthError,
} from '@gyblos/protocol/buyer-auth';
import { decodeUtf8, isJsonContentType, parseJson } from '@gyblos/worker/json';

import {
  AUTH_CAUSE,
  AUTH_HTTP,
  AUTH_PHASE,
  AUTH_STATUS_RANGE,
  type AuthCause,
  type AuthPhase,
} from './constants';

export class AuthRefusal extends Error {
  constructor(
    readonly code: BuyerAuthError,
    readonly status: (typeof AUTH_HTTP)[keyof typeof AUTH_HTTP],
    readonly phase: AuthPhase = AUTH_PHASE.UNEXPECTED,
    readonly cause: AuthCause = AUTH_CAUSE.ERROR,
    readonly retryAfter?: number,
  ) {
    super(code);
  }
}
export function invalid(): never {
  throw new AuthRefusal(ERROR.INVALID, AUTH_HTTP.INVALID);
}
export function unavailable(
  phase: AuthPhase,
  cause?: AuthCause,
  retryAfter?: number,
): never {
  throw new AuthRefusal(
    ERROR.UNAVAILABLE,
    AUTH_HTTP.UNAVAILABLE,
    phase,
    cause,
    retryAfter,
  );
}
export function transportCause(error: unknown): AuthCause {
  return error instanceof DOMException && error.name === 'TimeoutError'
    ? AUTH_CAUSE.TIMEOUT
    : AUTH_CAUSE.NETWORK;
}
export function statusCause(status: number): AuthCause {
  if (status === AUTH_HTTP.RATE_LIMITED) return AUTH_CAUSE.RATE_LIMITED;
  if (
    status >= AUTH_STATUS_RANGE.CLIENT_MIN &&
    status < AUTH_STATUS_RANGE.SERVER_MIN
  )
    return AUTH_CAUSE.STATUS_4XX;
  if (
    status >= AUTH_STATUS_RANGE.SERVER_MIN &&
    status < AUTH_STATUS_RANGE.SERVER_MAX
  )
    return AUTH_CAUSE.STATUS_5XX;
  return AUTH_CAUSE.STATUS_OTHER;
}
export function unauthorized(): never {
  throw new AuthRefusal(ERROR.UNAUTHORIZED, AUTH_HTTP.UNAUTHORIZED);
}
export function expired(): never {
  throw new AuthRefusal(ERROR.EXPIRED, AUTH_HTTP.EXPIRED);
}

export async function readJson(
  message: Request | Response,
  maxBytes: number,
  fail: () => never,
  tooLarge: () => never = fail,
): Promise<unknown> {
  if (!message.body) return fail();
  if (Number(message.headers.get('content-length')) > maxBytes)
    return tooLarge();
  const bytes = new Uint8Array(maxBytes);
  const reader = message.body.getReader();
  let length = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    if (length + chunk.value.length > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return tooLarge();
    }
    bytes.set(chunk.value, length);
    length += chunk.value.length;
  }
  return parseJson(decodeUtf8(bytes.subarray(0, length), fail), fail);
}
export function bodyOf(request: Request) {
  if (!isJsonContentType(request.headers.get('content-type') ?? undefined))
    return invalid();
  return readJson(request, LIMIT.maxBodyBytes, invalid, () => {
    throw new AuthRefusal(ERROR.INVALID, AUTH_HTTP.TOO_LARGE);
  });
}
