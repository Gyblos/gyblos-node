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

async function readBounded(request: Request): Promise<Uint8Array | null> {
  if (request.body === null) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let next = await reader.read();
  while (!next.done) {
    total += next.value.byteLength;
    if (total > CREDIT_LIMITS.maxBodyBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(next.value);
    next = await reader.read();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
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
  const bytes = await readBounded(request);
  if (bytes === null)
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
