// Owns safe index URLs, the injected fetch with a deadline and bounded incremental body reads.
// It must not verify records or touch the global fetch; failures surface as static DiscoveryError codes.
import { LOOPBACK_HOST_NAMES } from '@gyblos/config';
import { SELLER_HTTPS } from '@gyblos/protocol/constants';
import { HTTPS_PEER } from '@gyblos/protocol/https-peer';
import type { DiscoveryTransport } from '@gyblos/protocol/https-route';

import {
  DISCOVERY_ERROR_CODES,
  DISCOVERY_LIMITS,
  HTTP_STATUS,
  INDEX_QUERY_REJECTION,
  type DiscoveryErrorCode,
} from './constants';
import { DiscoveryError, discoveryFail } from './errors';

export type DiscoveryFetch = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(LOOPBACK_HOST_NAMES);
const HTTPS_PROTOCOL = 'https:';
const LOOPBACK_PROTOCOL = 'http:';

// Accepts https, or http only on a loopback host (local tests and a self-run index).
export function indexUrl(baseUrl: unknown, path: string, query = ''): string {
  if (typeof baseUrl !== 'string')
    discoveryFail(DISCOVERY_ERROR_CODES.INVALID_INPUT);
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return discoveryFail(DISCOVERY_ERROR_CODES.INVALID_INPUT);
  }
  if (base.username || base.password || base.search || base.hash)
    discoveryFail(DISCOVERY_ERROR_CODES.INVALID_INPUT);
  const secure =
    base.protocol === HTTPS_PROTOCOL ||
    (base.protocol === LOOPBACK_PROTOCOL && LOOPBACK_HOSTS.has(base.hostname));
  if (!secure) discoveryFail(DISCOVERY_ERROR_CODES.INSECURE_URL);
  return `${base.origin}${base.pathname.replace(/\/+$/, '')}${path}${query}`;
}

export function validateDiscoveryBaseUrl(value: string) {
  indexUrl(value, '');
}

export interface TransportFilter {
  https?: boolean;
  auto?: boolean;
}

export function checkTransport({
  https,
  auto,
}: TransportFilter): DiscoveryTransport | undefined {
  if (
    (https !== undefined && typeof https !== 'boolean') ||
    (auto !== undefined && typeof auto !== 'boolean') ||
    (auto && https)
  )
    return discoveryFail(DISCOVERY_ERROR_CODES.INVALID_INPUT);
  if (auto) return SELLER_HTTPS.auto;
  return https ? HTTPS_PEER.scheme : undefined;
}

export function transportQuery(
  transport: DiscoveryTransport | undefined,
  separator: '?' | '&',
) {
  return transport ? separator + SELLER_HTTPS.transport + '=' + transport : '';
}

export function timeoutOf(value: unknown): number {
  if (value === undefined) return DISCOVERY_LIMITS.defaultTimeoutMs;
  if (
    !Number.isSafeInteger(value) ||
    typeof value !== 'number' ||
    value < 1 ||
    value > DISCOVERY_LIMITS.maxTimeoutMs
  )
    return discoveryFail(DISCOVERY_ERROR_CODES.INVALID_INPUT);
  return value;
}

export interface IndexRequest {
  baseUrl: string;
  fetch: DiscoveryFetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface DeadlineRequest {
  url: string;
  init: RequestInit;
  fetch: DiscoveryFetch;
  timeoutMs: number;
  signal?: AbortSignal;
}

// Runs one request under a deadline; `read` consumes the response before the deadline ends.
export async function withDeadline<T>(
  request: DeadlineRequest,
  read: (
    response: Response,
    aborted: Promise<never>,
    legacy: boolean,
  ) => Promise<T>,
  legacyUrl?: string,
): Promise<T> {
  if (typeof request.fetch !== 'function')
    discoveryFail(DISCOVERY_ERROR_CODES.INVALID_INPUT);
  if (request.signal?.aborted)
    return discoveryFail(DISCOVERY_ERROR_CODES.CANCELLED);
  const controller = new AbortController();
  let expire = (_code: DiscoveryErrorCode) => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    expire = (code) => reject(new DiscoveryError(code));
  });
  // Callers may never await `aborted`; keep its rejection observed.
  aborted.catch(() => {});
  const cancel = () => {
    controller.abort();
    expire(DISCOVERY_ERROR_CODES.CANCELLED);
  };
  request.signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => {
    controller.abort();
    expire(DISCOVERY_ERROR_CODES.TIMEOUT);
  }, request.timeoutMs);
  try {
    const response = await Promise.race([
      send(request, controller.signal),
      aborted,
    ]);
    if (
      legacyUrl &&
      request.init.method === 'GET' &&
      response.status === HTTP_STATUS.BAD_REQUEST &&
      (await legacyIndex(response, aborted))
    ) {
      if (controller.signal.aborted) return await aborted;
      const legacy = await Promise.race([
        send({ ...request, url: legacyUrl }, controller.signal),
        aborted,
      ]);
      return await read(legacy, aborted, true);
    }
    return await read(response, aborted, false);
  } finally {
    clearTimeout(timer);
    request.signal?.removeEventListener('abort', cancel);
  }
}

async function legacyIndex(response: Response, aborted: Promise<never>) {
  try {
    const body = await readJson(
      response,
      DISCOVERY_LIMITS.maxPublishResponseBytes,
      aborted,
    );
    return (
      isPlainObject(body, ['error']) && body.error === INDEX_QUERY_REJECTION
    );
  } catch (error) {
    if (isDeadlineError(error)) throw error;
    return false;
  }
}

async function send(request: DeadlineRequest, signal: AbortSignal) {
  let response: unknown;
  try {
    response = await request.fetch(request.url, {
      ...request.init,
      signal,
      redirect: 'error',
    });
  } catch (error) {
    throw new DiscoveryError(
      signal.aborted
        ? DISCOVERY_ERROR_CODES.TIMEOUT
        : DISCOVERY_ERROR_CODES.NETWORK,
      undefined,
      { cause: error },
    );
  }
  if (!(response instanceof Response))
    return discoveryFail(DISCOVERY_ERROR_CODES.MALFORMED_RESPONSE);
  if (signal.aborted) {
    discard(response);
    return discoveryFail(DISCOVERY_ERROR_CODES.CANCELLED);
  }
  return response;
}

// Releases an unread body without waiting on a peer that may never finish.
export function discard(response: Response) {
  response.body?.cancel().catch(() => {});
}

// Reads at most `maxBytes`, chunk by chunk, then decodes strict UTF-8 and parses JSON as unknown.
export async function readJson(
  response: Response,
  maxBytes: number,
  aborted: Promise<never>,
): Promise<unknown> {
  const declared = response.headers.get('content-length');
  if (declared !== null && Number(declared) > maxBytes) {
    discard(response);
    discoveryFail(DISCOVERY_ERROR_CODES.RESPONSE_TOO_LARGE, response.status);
  }
  const reader = response.body?.getReader();
  if (!reader) return discoveryFail(DISCOVERY_ERROR_CODES.MALFORMED_RESPONSE);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const chunk = await Promise.race([reader.read(), aborted]);
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > maxBytes)
        discoveryFail(
          DISCOVERY_ERROR_CODES.RESPONSE_TOO_LARGE,
          response.status,
        );
      chunks.push(chunk.value);
    }
  } catch (error) {
    reader.cancel().catch(() => {});
    if (error instanceof DiscoveryError) throw error;
    return discoveryFail(DISCOVERY_ERROR_CODES.NETWORK, response.status);
  }
  return parseBody(chunks, total, response.status);
}

function parseBody(chunks: Uint8Array[], total: number, status: number) {
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return discoveryFail(DISCOVERY_ERROR_CODES.MALFORMED_RESPONSE, status);
  }
}

export function failStatus(
  response: Response,
  code: DiscoveryErrorCode,
): never {
  discard(response);
  return discoveryFail(code, response.status);
}

// The deadline or the caller ended the read, as opposed to the body being unreadable.
export const isDeadlineError = (error: unknown) =>
  error instanceof DiscoveryError &&
  (error.code === DISCOVERY_ERROR_CODES.TIMEOUT ||
    error.code === DISCOVERY_ERROR_CODES.CANCELLED);

// The index's static `{ "error": code }` mapped through `known`, else `fallback`.
export function rejectionCode(
  body: unknown,
  known: ReadonlyMap<string, DiscoveryErrorCode>,
  fallback: DiscoveryErrorCode,
) {
  const code = isPlainObject(body, ['error']) ? body.error : undefined;
  return (typeof code === 'string' ? known.get(code) : undefined) ?? fallback;
}

export function isPlainObject(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}
