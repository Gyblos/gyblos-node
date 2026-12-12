import type { ContentfulStatusCode } from 'hono/utils/http-status';

import {
  checkJsonDepth,
  decodeUtf8,
  isJsonContentType,
  parseJson,
} from '@gyblos/worker/json';
import { isSecureRequest } from '@gyblos/worker/secure-request';

import {
  CREDIT_CODES,
  CREDIT_LIMITS,
  CREDIT_STATUS,
  type CreditCode,
} from './constants';

export class Refusal extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: CreditCode,
  ) {
    super(code);
    this.name = 'Refusal';
  }
}

export function refuse(status: ContentfulStatusCode, code: CreditCode): never {
  throw new Refusal(status, code);
}

export function requireHttps(url: string): void {
  if (!isSecureRequest(url, false, new Set<string>()))
    refuse(CREDIT_STATUS.BAD_REQUEST, CREDIT_CODES.HTTPS_REQUIRED);
}

export async function readJsonBody(request: Request): Promise<unknown> {
  if (!isJsonContentType(request.headers.get('content-type') ?? undefined))
    refuse(
      CREDIT_STATUS.UNSUPPORTED_MEDIA_TYPE,
      CREDIT_CODES.UNSUPPORTED_MEDIA_TYPE,
    );
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > CREDIT_LIMITS.maxBodyBytes)
    refuse(CREDIT_STATUS.PAYLOAD_TOO_LARGE, CREDIT_CODES.BODY_TOO_LARGE);
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > CREDIT_LIMITS.maxBodyBytes)
    refuse(CREDIT_STATUS.PAYLOAD_TOO_LARGE, CREDIT_CODES.BODY_TOO_LARGE);
  const fail = () =>
    refuse(CREDIT_STATUS.BAD_REQUEST, CREDIT_CODES.INVALID_REQUEST);
  const value = parseJson(decodeUtf8(bytes, fail), fail);
  checkJsonDepth(value, CREDIT_LIMITS.maxJsonDepth, fail);
  return value;
}

export function invalidRequestOnFailure<T>(parse: () => T): T {
  try {
    return parse();
  } catch {
    return refuse(CREDIT_STATUS.BAD_REQUEST, CREDIT_CODES.INVALID_REQUEST);
  }
}
