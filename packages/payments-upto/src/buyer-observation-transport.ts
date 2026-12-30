// Bounds and validates finalized buyer-observation RPC responses before SDK parsing.
import { setTimeout as delay } from 'node:timers/promises';

import {
  createSolanaRpcFromTransport,
  SOLANA_ERROR__JSON_RPC__INTERNAL_ERROR,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_NODE_UNHEALTHY,
  type RpcTransport,
} from '@solana/kit';
import {
  parseJsonWithBigInts,
  stringifyJsonWithBigInts,
} from '@solana/rpc-spec-types';
import {
  hasUptoTokenAmount,
  hasUptoTokenAttribution,
  hasUptoTransactionStatus,
} from 'x402-upto-metered';

import { HTTP_STATUS, TIMEOUTS } from '@gyblos/config';
import { PAYMENT_ERROR_CODES } from '@gyblos/protocol/constants';
import { PaymentError } from '@gyblos/protocol/payment';

import { beforeAbort } from './buyer-observation-rpc';
import {
  BUYER_CHANNELS_RPC_METHODS,
  BUYER_OBSERVATION,
  BUYER_OBSERVATION_RPC_METHODS,
  BUYER_RECOVERY_RPC_METHODS,
  BUYER_RPC_READ_DIAGNOSTICS,
  BUYER_RPC_READ_RETRY,
  BUYER_SEND_TRANSACTION,
  BUYER_TRANSACTION_READ,
} from './constants';
import { rateLimitedFetch } from './rpc-rate-limit';

export type BuyerObservationFetch = (
  url: string,
  init: RequestInit,
) => Promise<Response>;
const { codes: FAILED } = BUYER_RPC_READ_DIAGNOSTICS;
type FailureCode = (typeof FAILED)[keyof typeof FAILED];
class FailedRead extends PaymentError {
  constructor(
    readonly reason: FailureCode,
    readonly transient = false,
  ) {
    super(PAYMENT_ERROR_CODES.UNAVAILABLE);
  }
}
function unavailable(): never {
  throw new PaymentError(PAYMENT_ERROR_CODES.UNAVAILABLE);
}
function invalid(): never {
  throw new FailedRead(FAILED.INVALID);
}
type BuyerRpcMethod =
  | (typeof BUYER_RECOVERY_RPC_METHODS)[number]
  | (typeof BUYER_CHANNELS_RPC_METHODS)[number];
export interface ObservationFailure<
  M extends BuyerRpcMethod = (typeof BUYER_OBSERVATION_RPC_METHODS)[number],
> {
  method: M;
  code: FailureCode;
}
const TRANSIENT_RPC_ERRORS: ReadonlySet<number> = new Set([
  SOLANA_ERROR__JSON_RPC__INTERNAL_ERROR,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_NODE_UNHEALTHY,
]);
function requestOf<M extends BuyerRpcMethod>(
  payload: unknown,
  methods: readonly M[],
) {
  if (
    !payload ||
    typeof payload !== 'object' ||
    !('id' in payload) ||
    typeof payload.id !== 'string' ||
    !('jsonrpc' in payload) ||
    payload.jsonrpc !== '2.0' ||
    !('method' in payload)
  )
    return undefined;
  const method = methods.find((listed) => listed === payload.method);
  return method && { id: payload.id, method };
}
function active(
  signal: AbortSignal,
  deadline: number,
  now: () => number,
): void {
  const time = now();
  if (signal.aborted || !Number.isFinite(time) || time >= deadline)
    throw new FailedRead(FAILED.TIMEOUT);
}
async function reached<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch {
    throw new FailedRead(FAILED.UNREACHABLE, true);
  }
}
async function bodyText(
  response: Response,
  signal: AbortSignal,
  deadline: number,
  now: () => number,
): Promise<string> {
  const limit = BUYER_OBSERVATION.maxResponseBytes;
  const length = response.headers.get('content-length');
  if (length !== null && Number(length) > limit) return invalid();
  const reader = response.body?.getReader();
  if (!reader) return invalid();
  const bytes = new Uint8Array(limit);
  let used = 0;
  try {
    for (;;) {
      active(signal, deadline, now);
      const chunk = await beforeAbort(signal, () => reached(reader.read()));
      active(signal, deadline, now);
      if (chunk.done) break;
      if (chunk.value.byteLength > limit - used) return invalid();
      bytes.set(chunk.value, used);
      used += chunk.value.byteLength;
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(
      bytes.subarray(0, used),
    );
  } finally {
    reader.cancel().catch(() => {});
    try {
      reader.releaseLock();
    } catch {
      /* A cancelled reader may still be pending. */
    }
  }
}
function tokenBalances(value: unknown): boolean {
  if (value === null) return true;
  if (!value || typeof value !== 'object' || !('meta' in value)) return false;
  const meta = value.meta;
  if (
    !hasUptoTransactionStatus(meta) ||
    !('preTokenBalances' in meta) ||
    !('postTokenBalances' in meta)
  )
    return false;
  return [meta.preTokenBalances, meta.postTokenBalances].every(
    (balances) =>
      Array.isArray(balances) &&
      balances.every(
        (balance: unknown) =>
          hasUptoTokenAmount(balance) &&
          (meta.err !== null || hasUptoTokenAttribution(balance)),
      ),
  );
}
function transientError(error: unknown): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    'code' in error &&
    TRANSIENT_RPC_ERRORS.has(Number(error.code))
  );
}
function envelope(text: string, id: string, method: string): unknown {
  const value: unknown = parseJsonWithBigInts(text);
  if (
    !value ||
    typeof value !== 'object' ||
    !('jsonrpc' in value) ||
    value.jsonrpc !== '2.0' ||
    !('id' in value) ||
    value.id !== id
  )
    return invalid();
  if (!('result' in value) && 'error' in value)
    throw new FailedRead(FAILED.RPC_ERROR, transientError(value.error));
  if (
    !('result' in value) ||
    !Object.hasOwn(value, 'result') ||
    Object.hasOwn(value, 'error')
  )
    return invalid();
  if (method === BUYER_TRANSACTION_READ && !tokenBalances(value.result))
    return invalid();
  return value;
}
export function createBuyerObservationRpc(
  url: string,
  fetcher: BuyerObservationFetch = globalThis.fetch,
  now: () => number = () => performance.now(),
  onFailure?: (failure: ObservationFailure) => void,
) {
  return boundedRpc(
    url,
    fetcher,
    now,
    BUYER_OBSERVATION_RPC_METHODS,
    onFailure,
  );
}
export function createBuyerChannelsRpc(
  url: string,
  fetcher: BuyerObservationFetch = globalThis.fetch,
) {
  return boundedRpc(
    url,
    fetcher,
    () => performance.now(),
    BUYER_CHANNELS_RPC_METHODS,
  );
}
export function createBuyerRecoveryRpc(url: string) {
  return boundedRpc(
    url,
    globalThis.fetch,
    () => performance.now(),
    BUYER_RECOVERY_RPC_METHODS,
  );
}
function observed<M extends BuyerRpcMethod>(
  failure: ObservationFailure<M>,
  observe?: (failure: ObservationFailure<M>) => void,
) {
  try {
    observe?.(failure);
  } catch {
    return;
  }
}
function failedRead(error: unknown, signal: AbortSignal) {
  if (signal.aborted)
    return signal.reason instanceof DOMException &&
      signal.reason.name === 'TimeoutError'
      ? new FailedRead(FAILED.TIMEOUT)
      : undefined;
  return error instanceof FailedRead ? error : new FailedRead(FAILED.INVALID);
}
function dispatched(
  send: BuyerObservationFetch,
  url: string,
  payload: unknown,
  method: BuyerRpcMethod,
  signal: AbortSignal,
) {
  const dispatch = () =>
    send(url, {
      method: 'POST',
      body: stringifyJsonWithBigInts(payload),
      signal,
      redirect: 'error',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json; charset=utf-8',
      },
    });
  if (method === BUYER_SEND_TRANSACTION) return dispatch();
  return beforeAbort(signal, () => {
    const pending = dispatch();
    void pending.then(
      (late) => {
        if (late instanceof Response && signal.aborted)
          late.body?.cancel().catch(() => {});
      },
      () => {},
    );
    return pending;
  });
}
function boundedRpc<M extends BuyerRpcMethod>(
  url: string,
  fetcher: BuyerObservationFetch,
  now: () => number,
  methods: readonly M[],
  onFailure?: (failure: ObservationFailure<M>) => void,
) {
  const send = rateLimitedFetch(fetcher);
  async function answer(
    payload: unknown,
    { id, method }: { id: string; method: M },
    signal: AbortSignal,
    deadline: number,
  ): Promise<unknown> {
    let response: Response | undefined;
    try {
      active(signal, deadline, now);
      response = await reached(dispatched(send, url, payload, method, signal));
      if (!(response instanceof Response)) return invalid();
      active(signal, deadline, now);
      if (!response.ok)
        throw new FailedRead(
          FAILED.REFUSED,
          response.status >= HTTP_STATUS.internalServerError,
        );
      const text = await bodyText(response, signal, deadline, now);
      active(signal, deadline, now);
      const result = envelope(text, id, method);
      active(signal, deadline, now);
      return result;
    } finally {
      response?.body?.cancel().catch(() => {});
    }
  }
  function transport<TResponse>(
    request: Parameters<RpcTransport>[0],
  ): Promise<TResponse>;
  async function transport({
    payload,
    signal: external,
  }: Parameters<RpcTransport>[0]): Promise<unknown> {
    const signal = AbortSignal.any([
      AbortSignal.timeout(TIMEOUTS.rpc),
      ...(external ? [external] : []),
    ]);
    const deadline = now() + TIMEOUTS.rpc;
    const request = requestOf(payload, methods);
    if (!request || !Number.isFinite(deadline)) return unavailable();
    const { method } = request;
    const retries =
      method === BUYER_SEND_TRANSACTION ? 0 : BUYER_RPC_READ_RETRY.retries;
    for (let attempt = 0; ; attempt++)
      try {
        return await answer(payload, request, signal, deadline);
      } catch (error) {
        const failed = failedRead(error, signal);
        if (!failed?.transient || attempt >= retries) {
          if (failed) observed({ method, code: failed.reason }, onFailure);
          return unavailable();
        }
        await delay(BUYER_RPC_READ_RETRY.baseMs * 2 ** attempt, undefined, {
          signal,
        }).catch(() => undefined);
      }
  }
  return createSolanaRpcFromTransport(transport);
}
