// Executes one independently verified free quote against one authenticated seller.
// Tracks possible prompt transmission conservatively; never selects sellers or enables payments.
import { TRANSPORT_TIMEOUTS } from '@gyblos/config';
import {
  CONTROL_LIMITS,
  FREE_EXECUTION,
  FREE_EXECUTION_CODES,
  FREE_STREAM,
  type FreeExecutionCode,
} from '@gyblos/protocol/constants';
import {
  FreeExecutionError,
  matchFreeExecutionResponse,
  verifyFreeExecutionRequest,
  type FreeExecutionRequest,
} from '@gyblos/protocol/free-execution';
import {
  encodeFreeExecutionRequest,
  FreeExecutionResponseReader,
} from '@gyblos/protocol/free-execution-framing';
import { validateOfferV2Time } from '@gyblos/protocol/offer-v2';
import type {
  BuyerConnection as Connection,
  BuyerEndpoint as Endpoint,
  PeerAddress as EndpointAddr,
} from '@gyblos/protocol/peer';

import { HTTP_OVER_IROH, IROH_DEADLINES } from './constants';
import type { ControlStream } from './control-io';
import { closedBusy, noteExecution } from './control-refusal';
import { FreeClientError, freeClientIo } from './free-client-errors';
import { readFreeStreamResponse } from './free-stream-client';
import { observedRoute, relayOnlyAllows } from './paths';
import type { DispatchPath } from './types';

export { FreeClientError } from './free-client-errors';

async function readResponse(
  stream: ControlStream,
  check: () => void,
  state: FreeClientState,
) {
  const reader = new FreeExecutionResponseReader();
  const prefix = Uint8Array.from(
    await stream.recv.readExact(CONTROL_LIMITS.prefixBytes),
  );
  check();
  reader.push(prefix);
  const size = new DataView(prefix.buffer).getUint32(0);
  reader.push(
    Uint8Array.from(
      await stage(stream.recv.readExact(size), IROH_DEADLINES.ingressMs, state),
    ),
  );
  check();
  if ((await trailing(stream, state)).length)
    throw new FreeExecutionError(FREE_EXECUTION_CODES.INVALID);
  check();
  return reader.finish();
}
// The end-of-stream check after a complete response: any byte is invalid, but a connection that breaks
// once the whole answer arrived has lost nothing, so the answer stands rather than counting as a failure
// (which a buyer may otherwise resend to another seller). A deadline or cancellation still fails.
async function trailing(stream: ControlStream, state: FreeClientState) {
  try {
    return await stage(stream.recv.read(1), IROH_DEADLINES.ingressMs, state);
  } catch (error) {
    if (error instanceof FreeExecutionError || state.lifetime.signal.aborted)
      throw error;
    return [];
  }
}
interface FreeClientOptions {
  // Trusted host guard runs synchronously after authentication and immediately before transmission.
  beforeExecute?(path: DispatchPath): void;
  onDelta?: (text: string) => Promise<void>;
  now?: () => number;
  requestMs?: number;
  relayOnly?: boolean;
  relayAllowed?: (origin: string) => boolean;
}
interface FreeClientState {
  operation?: Promise<unknown>;
  pending: Promise<unknown>[];
  used: boolean;
  sent: boolean;
  consuming?: boolean;
  connection?: Connection;
  lifetime: AbortController;
}
async function runFreeRequest(
  request: FreeExecutionRequest,
  endpoint: Pick<Endpoint, 'id' | 'connect'>,
  remote: EndpointAddr,
  identity: { owner: string; nodeId: string },
  options: FreeClientOptions,
  state: FreeClientState,
  check: () => void,
  authenticate: (value: unknown) => Promise<FreeExecutionRequest>,
) {
  const bytes = encodeFreeExecutionRequest(request);
  check();
  const relay = remote.relayUrl();
  if (
    remote.id().toString() !== identity.nodeId ||
    (relay && !options.relayAllowed?.(relay)) ||
    (options.relayOnly && !relay)
  )
    throw new FreeExecutionError(FREE_EXECUTION_CODES.PEER);
  const connecting = endpoint
    .connect(remote, [
      ...Buffer.from(options.onDelta ? FREE_STREAM.alpn : FREE_EXECUTION.alpn),
    ])
    .then((connected) => {
      if (state.lifetime.signal.aborted) {
        connected.close(HTTP_OVER_IROH.streamCloseCode, []);
        check();
      }
      return connected;
    });
  const connected = await stage(
    connecting,
    TRANSPORT_TIMEOUTS.connectMs,
    state,
  );
  state.connection = connected;
  const route = () => {
    check();
    if (
      connected.remoteId().toString() !== identity.nodeId ||
      (options.relayOnly && !relayOnlyAllows(connected))
    )
      throw new FreeExecutionError(FREE_EXECUTION_CODES.PEER);
  };
  route();
  await authenticate(request);
  route();
  const stream = freeClientIo(
    await stage(connected.openBi(), IROH_DEADLINES.egressMs, state),
    () => state.sent,
  );
  route();
  // Opening a stream can take time; validate zero-skew expiry immediately before transmission.
  await authenticate(request);
  route();
  // Authentication yields during crypto; resample time without awaiting before the first write.
  try {
    validateOfferV2Time(request.quote.offer, (options.now ?? Date.now)());
  } catch {
    throw new FreeExecutionError(FREE_EXECUTION_CODES.EXPIRED);
  }
  options.beforeExecute?.({
    route: observedRoute(connected),
    relayUrl: relay ?? null,
  });
  noteExecution(endpoint, identity.nodeId);
  state.sent = true;
  await stage(
    (async () => {
      await stream.send.writeAll([...bytes]);
      route();
      await stream.send.finish();
      route();
    })(),
    IROH_DEADLINES.egressMs,
    state,
  );
  return readFreeResult(stream, request, route, state, options);
}
async function readFreeResult(
  stream: ControlStream,
  request: FreeExecutionRequest,
  route: () => void,
  state: FreeClientState,
  options: FreeClientOptions,
) {
  if (options.onDelta)
    return readFreeStreamResponse(
      stream,
      request,
      route,
      (operation, milliseconds) => stage(operation, milliseconds, state),
      async (text) => {
        state.consuming = true;
        try {
          await stage(
            Promise.resolve().then(() => options.onDelta!(text)),
            IROH_DEADLINES.egressMs,
            state,
          );
        } catch (error) {
          throw new FreeClientError(
            error instanceof FreeExecutionError
              ? error.code
              : FREE_EXECUTION_CODES.INTERNAL,
            state.sent,
            false,
            {},
            false,
            true,
          );
        } finally {
          state.consuming = false;
        }
      },
    );
  const response = await readResponse(stream, route, state);
  const result = await matchFreeExecutionResponse(response, request);
  route();
  return result;
}
export function createFreeExecutionClient(
  endpoint: Pick<Endpoint, 'id' | 'connect'>,
  remote: EndpointAddr,
  trust: { owner: string; nodeId: string },
  options: FreeClientOptions = {},
) {
  const now = options.now ?? Date.now;
  const identity = { ...trust };
  const state: FreeClientState = {
    pending: [],
    used: false,
    sent: false,
    lifetime: new AbortController(),
  };
  const close = () => closeClientState(state);
  let cancelExecution: (() => void) | undefined;
  const authenticate = (value: unknown) =>
    authenticateFreeRequest(value, endpoint, identity, now);

  return {
    async execute(value: unknown, external?: AbortSignal) {
      if (state.used)
        throw new FreeClientError(FREE_EXECUTION_CODES.REPLAY, state.sent);
      state.used = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let abort = () => {};
      let reason: FreeExecutionCode = FREE_EXECUTION_CODES.CANCELLED;
      const check = () => {
        if (state.lifetime.signal.aborted) throw new FreeExecutionError(reason);
      };
      const cancelled = new Promise<never>((_resolve, reject) => {
        abort = () => {
          close();
          reject(clientCancellation(reason, state));
        };
        external?.addEventListener('abort', abort, { once: true });
        timer = setTimeout(() => {
          reason = FREE_EXECUTION_CODES.TIMEOUT;
          abort();
        }, options.requestMs ?? TRANSPORT_TIMEOUTS.requestMs);
      });
      cancelExecution = abort;
      try {
        if (external?.aborted) abort();
        const operation = (async () => {
          check();
          return runFreeRequest(
            await authenticate(value),
            endpoint,
            remote,
            identity,
            options,
            state,
            check,
            authenticate,
          );
        })();
        state.operation = operation;
        return await Promise.race([operation, cancelled]);
      } catch (error) {
        throw clientError(error, state);
      } finally {
        cancelExecution = undefined;
        clearTimeout(timer);
        external?.removeEventListener('abort', abort);
        close();
      }
    },
    close() {
      cancelExecution?.();
      close();
    },
    async settled() {
      await state.operation?.catch(() => undefined);
      await Promise.allSettled(state.pending);
    },
  };
}

function clientCancellation(reason: FreeExecutionCode, state: FreeClientState) {
  return new FreeClientError(
    reason,
    state.sent,
    false,
    {},
    false,
    state.consuming,
  );
}

function clientError(error: unknown, { sent, connection }: FreeClientState) {
  if (error instanceof FreeClientError)
    return error.ioFailure && closedBusy(connection?.closeReason())
      ? new FreeClientError(FREE_EXECUTION_CODES.BUSY, sent, true)
      : error;
  if (!(error instanceof FreeExecutionError))
    return new FreeClientError(FREE_EXECUTION_CODES.INTERNAL, sent);
  return new FreeClientError(error.code, sent, error.remote, error);
}

function authenticateFreeRequest(
  value: unknown,
  endpoint: Pick<Endpoint, 'id'>,
  identity: { owner: string; nodeId: string },
  now: () => number,
) {
  return verifyFreeExecutionRequest(value, {
    ...identity,
    remoteNodeId: endpoint.id().toString(),
    now: now(),
  });
}

function closeClientState(state: FreeClientState) {
  state.lifetime.abort();
  state.connection?.close(HTTP_OVER_IROH.streamCloseCode, []);
  state.connection = undefined;
}
async function stage<T>(
  operation: Promise<T>,
  milliseconds: number,
  state: FreeClientState,
): Promise<T> {
  state.pending.push(operation);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          closeClientState(state);
          reject(new FreeExecutionError(FREE_EXECUTION_CODES.TIMEOUT));
        }, milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
