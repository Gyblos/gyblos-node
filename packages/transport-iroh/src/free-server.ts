// Serves the isolated free data channel under endpoint admission and existing inference deadlines.
// The caller owns inference policy; transport never imports engines, payments or node code.
import { TRANSPORT_TIMEOUTS } from '@gyblos/config';
import {
  CONTROL_LIMITS,
  FREE_EXECUTION,
  FREE_EXECUTION_CODES,
} from '@gyblos/protocol/constants';
import {
  freeExecutionFail as fail,
  FreeExecutionError,
  type FreeExecutionResponse,
} from '@gyblos/protocol/free-execution';
import {
  encodeFreeExecutionResponse,
  FreeExecutionRequestReader,
} from '@gyblos/protocol/free-execution-framing';
import type { SellerConnection as Connection } from '@gyblos/protocol/peer';

import { HTTP_OVER_IROH, IROH_DEADLINES } from './constants';
import { writeResponseFrame, type ControlStream } from './control-io';
import { streamFreeResponse } from './free-stream-server';
import { handleIrohConnection } from './iroh-connection';
import { selectedRoute } from './paths';
import type { RouteProbe } from './types';

export interface FreeExecutionService {
  stream?(
    value: unknown,
    peer: string,
    signal: AbortSignal,
    onDelta: (text: string) => Promise<void>,
    route?: RouteProbe,
    remainingMs?: () => number,
  ): Promise<FreeExecutionResponse>;
  respond(
    value: unknown,
    peer: string,
    signal: AbortSignal,
    route?: RouteProbe,
    remainingMs?: () => number,
  ): Promise<FreeExecutionResponse>;
}
// Hands every request on one connection that connection's route probe; nothing else changes.
export function routedFreeService(
  service: FreeExecutionService,
  route: RouteProbe,
): FreeExecutionService {
  const { stream } = service;
  return {
    respond: (value, peer, signal, _probe, remainingMs) =>
      service.respond(value, peer, signal, route, remainingMs),
    ...(stream
      ? {
          stream: (value, peer, signal, onDelta, _probe, remainingMs) =>
            stream.call(
              service,
              value,
              peer,
              signal,
              onDelta,
              route,
              remainingMs,
            ),
        }
      : {}),
  };
}
interface FreeStreamDeadlines {
  ingressMs?: number;
  requestMs?: number;
  egressMs?: number;
}
function check(signal: AbortSignal, allowed: () => boolean) {
  if (signal.aborted) return fail(FREE_EXECUTION_CODES.CANCELLED);
  if (!allowed()) return fail(FREE_EXECUTION_CODES.PEER);
}
async function deadline<T>(
  operation: Promise<T>,
  milliseconds: number,
  cancel: (reason?: Error) => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const timeout = new FreeExecutionError(FREE_EXECUTION_CODES.TIMEOUT);
          cancel(timeout);
          reject(timeout);
        }, milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function receiving(signal: AbortSignal) {
  if (signal.aborted) return fail(FREE_EXECUTION_CODES.CANCELLED);
}
async function readRequest(stream: ControlStream, signal: AbortSignal) {
  receiving(signal);
  const reader = new FreeExecutionRequestReader();
  const prefix = Uint8Array.from(
    await stream.recv.readExact(CONTROL_LIMITS.prefixBytes),
  );
  receiving(signal);
  reader.push(prefix);
  const length = new DataView(prefix.buffer).getUint32(0);
  reader.push(Uint8Array.from(await stream.recv.readExact(length)));
  receiving(signal);
  if ((await stream.recv.read(1)).length)
    return fail(FREE_EXECUTION_CODES.INVALID);
  receiving(signal);
  return reader.finish();
}
async function readBoundedRequest(
  stream: ControlStream,
  signal: AbortSignal,
  milliseconds: number,
  cancel: (reason?: Error) => void,
) {
  const reading = readRequest(stream, signal);
  try {
    return await deadline(reading, milliseconds, cancel);
  } finally {
    await reading.catch(() => undefined);
  }
}
async function sendStreamingResponse(
  stream: ControlStream,
  request: Awaited<ReturnType<typeof readRequest>>,
  service: FreeExecutionService,
  peer: string,
  signal: AbortSignal,
  check: () => void,
  limits: FreeStreamDeadlines,
  cancel: (reason?: Error) => void,
  remainingMs: () => number,
) {
  await streamFreeResponse(
    request,
    service,
    peer,
    signal,
    check,
    async (frame) => {
      const writing = writeResponseFrame(stream, frame);
      try {
        await deadline(
          writing,
          limits.egressMs ?? IROH_DEADLINES.egressMs,
          cancel,
        );
      } finally {
        await writing.catch(() => undefined);
      }
    },
    remainingMs,
  );
  check();
  const finishing = stream.send.finish();
  try {
    await deadline(
      finishing,
      limits.egressMs ?? IROH_DEADLINES.egressMs,
      cancel,
    );
  } finally {
    await finishing.catch(() => undefined);
  }
  check();
}
async function sendCompleteResponse(
  stream: ControlStream,
  response: FreeExecutionResponse,
  check: () => void,
  limits: FreeStreamDeadlines,
  cancel: (reason?: Error) => void,
) {
  const bytes = encodeFreeExecutionResponse(response);
  const sending = (async () => {
    await stream.send.writeAll([...bytes]);
    check();
    await stream.send.finish();
  })();
  // The enclosing operation must not settle while a native writer is still pending.
  try {
    await deadline(sending, limits.egressMs ?? IROH_DEADLINES.egressMs, cancel);
  } finally {
    await sending.catch(() => undefined);
  }
}
function responseBudget(requestMs: number, limits: FreeStreamDeadlines) {
  const deadlineAt =
    performance.now() +
    requestMs -
    (limits.egressMs ?? IROH_DEADLINES.egressMs);
  return () => deadlineAt - performance.now();
}
export async function serveFreeExecutionStream(
  stream: ControlStream,
  service: FreeExecutionService,
  peer: string,
  close: () => void,
  external: AbortSignal,
  enter: () => (() => void) | undefined,
  routeAllowed: () => boolean = () => true,
  limits: FreeStreamDeadlines = {},
  streaming = false,
) {
  const release = enter();
  if (!release) {
    close();
    return;
  }
  const controller = new AbortController();
  let closed = false;
  const cancel = (reason?: Error) => {
    controller.abort(reason);
    if (!closed) {
      closed = true;
      close();
    }
  };
  const disconnect = () => cancel();
  external.addEventListener('abort', disconnect, { once: true });
  if (external.aborted) cancel();
  const requestMs = limits.requestMs ?? TRANSPORT_TIMEOUTS.requestMs;
  const remainingMs = responseBudget(requestMs, limits);
  const operation = Promise.resolve().then(async () => {
    check(controller.signal, routeAllowed);
    const request = await readBoundedRequest(
      stream,
      controller.signal,
      limits.ingressMs ?? IROH_DEADLINES.ingressMs,
      cancel,
    );
    check(controller.signal, routeAllowed);
    if (streaming) {
      await sendStreamingResponse(
        stream,
        request,
        service,
        peer,
        controller.signal,
        () => check(controller.signal, routeAllowed),
        limits,
        cancel,
        remainingMs,
      );
      return;
    }
    const response = await service.respond(
      request,
      peer,
      controller.signal,
      undefined,
      remainingMs,
    );
    check(controller.signal, routeAllowed);
    await sendCompleteResponse(
      stream,
      response,
      () => check(controller.signal, routeAllowed),
      limits,
      cancel,
    );
    check(controller.signal, routeAllowed);
  });
  try {
    await deadline(operation, requestMs, cancel);
  } catch {
    cancel();
  } finally {
    // An engine ignoring abort retains the shared request permit until its actual work settles.
    await operation.catch(() => undefined);
    external.removeEventListener('abort', disconnect);
    release();
  }
}
export async function handleFreeExecutionConnection(
  connection: Connection,
  service: FreeExecutionService,
  signal: AbortSignal,
  enter: () => (() => void) | undefined,
  isClosed: () => boolean,
  routeAllowed: () => boolean,
  streaming = false,
) {
  const peer = connection.remoteId().toString();
  const close = () => connection.close(HTTP_OVER_IROH.streamCloseCode, []);
  const routed = routedFreeService(service, () => selectedRoute(connection));
  await handleIrohConnection(
    connection,
    (stream) =>
      serveFreeExecutionStream(
        stream,
        routed,
        peer,
        close,
        signal,
        enter,
        routeAllowed,
        {},
        streaming,
      ),
    isClosed,
    { receiveBytes: FREE_EXECUTION.requestBytes + CONTROL_LIMITS.prefixBytes },
  );
}
