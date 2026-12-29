// Bounded session RPC over one bidirectional stream; generation and payment remain in the service.
import type { BiStream, Connection } from '@number0/iroh';

import { TRANSPORT_TIMEOUTS } from '@gyblos/config';
import {
  AGENT_REQUEST_LIMITS,
  BATCH_CHANNEL,
  BATCH_METHODS,
  batchChannelDigest,
  BatchChannelError,
  batchChannelResponse,
  batchError,
  batchRequestMs,
  parseBatchChannelRequest,
  type BatchChannelRequest,
  type BatchChannelResponse,
  type BatchChannelResult,
} from '@gyblos/protocol/batch-channel';
import type { BatchStreamTextEvent } from '@gyblos/protocol/batch-stream';
import { encodeControlFrame } from '@gyblos/protocol/control-framing';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { idleTimeout } from '@gyblos/runtime/idle-timeout';

import { turnlessService, type BatchTurn } from './batch-admission';
import { respondBlockApproval } from './batch-block-resume';
import { streamBatchBlocks } from './batch-block-server';
import type { BatchBlockExchange } from './batch-block-types';
import { ingressFor, ingressTime, type IngressLimits } from './batch-ingress';
import { batchDeadline, batchMessage, writeBatchFrame } from './batch-io';
import {
  meteredExecution,
  UNMETERED,
  type ExecutionQuota,
} from './batch-quota';
import { streamBatchResponse } from './batch-stream-server';
import { BATCH_IO, HTTP_OVER_IROH, IROH_DEADLINES } from './constants';
import type { ControlStream } from './control-io';
import { handleIrohConnection } from './iroh-connection';
import { selectedRoute } from './paths';
import type { RouteProbe } from './types';

export { BatchReadResetError, BatchWriteResetError } from './batch-io';

export type { BatchBlockExchange } from './batch-block-types';
export interface BatchChannelService {
  awaitsApproval?(
    approval: import('@gyblos/protocol/session-blocks').SessionApproval,
    peer: string,
  ): Promise<boolean> | undefined;
  channelOpen?(peer: string): boolean;
  resumeBlock?(
    approval: import('@gyblos/protocol/session-blocks').SessionBlockApproval,
    peer: string,
    signal: AbortSignal,
  ): Promise<import('@gyblos/protocol/session-blocks').SessionBlockAck>;
  exchange(
    request: BatchChannelRequest,
    peer: string,
    signal: AbortSignal,
    ...tail: BatchExchangeTail
  ): Promise<BatchChannelResult>;
  stop?(
    target: import('@gyblos/protocol/session-stop').SessionStopTarget,
    peer: string,
  ): boolean;
  running?(peer: string): boolean;
  topUp?(
    request: import('@gyblos/protocol/session-top-up').SessionTopUp,
    peer: string,
  ): Promise<string>;
}
// What an exchange takes after its request, peer and signal; layers that only forward it pass it whole.
export type BatchExchangeTail = [
  onDelta?: (text: string, event: BatchStreamTextEvent) => Promise<void>,
  blocks?: BatchBlockExchange,
  blockMode?: boolean,
  // Reads the connection's selected path for the execution's telemetry, as free execution does.
  route?: RouteProbe,
  onFragment?: () => Promise<void>,
  halt?: AbortSignal,
];
export interface BatchStreamLimits extends IngressLimits {
  blocks?: boolean;
  requestMs?: number;
  egressMs?: number;
  progress?: () => void;
}
async function errorReply(
  request: BatchChannelRequest,
  error: unknown,
): Promise<BatchChannelResponse> {
  return {
    version: BATCH_CHANNEL.version,
    requestId: request.requestId,
    requestDigest: await batchChannelDigest(request),
    error: { code: batchError(error).code },
  };
}
async function respondExecution(
  request: Extract<
    BatchChannelRequest,
    { method: typeof BATCH_METHODS.EXECUTE }
  >,
  stream: ControlStream,
  service: BatchChannelService,
  peer: string,
  signal: AbortSignal,
  check: () => void,
  cancel: (reason?: Error) => void,
  limits: BatchStreamLimits,
  quota: ExecutionQuota,
) {
  const admitted = meteredExecution(service, quota, check);
  const stage: import('./batch-block-io').BlockStage = (
    operation,
    milliseconds,
  ) =>
    batchDeadline(operation, milliseconds, cancel).then((value) => {
      limits.progress?.();
      return value;
    });
  const absolute = setTimeout(
    () => cancel(new BatchChannelError(PAID_EXECUTION_CODES.TIMEOUT)),
    batchRequestMs(request.params.input) +
      AGENT_REQUEST_LIMITS.transportMarginMs,
  );
  try {
    if (limits.blocks)
      return await streamBatchBlocks(
        request,
        stream,
        admitted,
        peer,
        signal,
        check,
        stage,
      );
    await streamBatchResponse(
      request,
      admitted,
      peer,
      signal,
      check,
      (bytes) =>
        stage(
          writeBatchFrame(stream, bytes),
          limits.egressMs ?? IROH_DEADLINES.egressMs,
        ),
      cancel,
    );
    check();
    await stage(
      stream.send.finish(),
      limits.egressMs ?? IROH_DEADLINES.egressMs,
    );
    check();
  } finally {
    clearTimeout(absolute);
  }
}
async function respond(
  stream: ControlStream,
  service: BatchChannelService,
  peer: string,
  signal: AbortSignal,
  check: () => void,
  cancel: (reason?: Error) => void,
  limits: BatchStreamLimits,
  quota: ExecutionQuota,
) {
  const raw = await readRequest(stream, check, cancel, limits);
  check();
  if (
    limits.blocks &&
    raw !== null &&
    typeof raw === 'object' &&
    'kind' in raw
  ) {
    return respondBlockApproval(
      raw,
      stream,
      service,
      peer,
      signal,
      check,
      (operation, milliseconds) =>
        batchDeadline(operation, milliseconds, cancel),
    );
  }
  const request = parseBatchChannelRequest(raw);
  if (request.method === BATCH_METHODS.EXECUTE)
    return respondExecution(
      request,
      stream,
      service,
      peer,
      signal,
      check,
      cancel,
      limits,
      quota,
    );
  let response: BatchChannelResponse;
  try {
    response = await batchChannelResponse(
      request,
      await service.exchange(
        request,
        peer,
        signal,
        undefined,
        undefined,
        limits.blocks,
      ),
    );
  } catch (error) {
    response = await errorReply(request, error);
  }
  check();
  let bytes: Uint8Array;
  try {
    bytes = encodeControlFrame(response, BATCH_CHANNEL.responseBytes);
  } catch {
    bytes = encodeControlFrame(
      await errorReply(request, new BatchChannelError(SESSION_CODES.LIMIT)),
      BATCH_CHANNEL.responseBytes,
    );
  }
  await batchDeadline(
    (async () => {
      check();
      await stream.send.writeAll([...bytes]);
      check();
      await stream.send.finish();
      check();
    })(),
    limits.egressMs ?? IROH_DEADLINES.egressMs,
    cancel,
  );
}
async function readRequest(
  stream: ControlStream,
  check: () => void,
  cancel: (reason?: Error) => void,
  limits: BatchStreamLimits,
) {
  const message = batchMessage(stream, BATCH_CHANNEL.requestBytes, check);
  const remainingMs = ingressTime(limits, message.received);
  while (await batchDeadline(message.read(), remainingMs(), cancel));
  const raw = message.finish();
  check();
  const duplex =
    limits.blocks &&
    raw !== null &&
    typeof raw === 'object' &&
    'method' in raw &&
    raw.method === BATCH_METHODS.EXECUTE;
  if (!duplex) {
    const remaining = remainingMs();
    if (
      remaining <= 0 ||
      (await batchDeadline(stream.recv.read(1), remaining, cancel)).length
    )
      throw new BatchChannelError(SESSION_CODES.INVALID);
    check();
  }
  return raw;
}
export async function serveBatchChannelStream(
  stream: ControlStream,
  service: BatchChannelService,
  peer: string,
  close: () => void,
  external: AbortSignal,
  enter: (signal: AbortSignal) => BatchTurn | Promise<BatchTurn>,
  allowed: () => boolean = () => true,
  limits: BatchStreamLimits = {},
  quota: ExecutionQuota = UNMETERED,
): Promise<void> {
  const controller = new AbortController();
  let release: (() => void) | undefined;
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
  const check = () => {
    if (controller.signal.aborted || !allowed())
      throw new BatchChannelError(PAID_EXECUTION_CODES.CANCELLED);
  };
  const timer = idleTimeout(
    () => cancel(new BatchChannelError(PAID_EXECUTION_CODES.TIMEOUT)),
    limits.requestMs ?? TRANSPORT_TIMEOUTS.requestMs,
  );
  const progress = () => timer.refresh();
  const open = service.channelOpen?.(peer);
  const operation = Promise.resolve().then(async () => {
    check();
    const ingressStarted = performance.now();
    const ingressLimit = limits.ingressMs ?? IROH_DEADLINES.ingressMs;
    // A peer may have received the previous FIN before its server continuation released admission.
    // Handoff and frame parsing share the original ingress budget; waiting never renews a deadline.
    const entering = Promise.resolve(enter(controller.signal));
    const turn = await batchDeadline(entering, ingressLimit, cancel);
    const busy = typeof turn === 'object';
    release = busy ? turn.busy : turn;
    check();
    if (!release) return cancel();
    const ingressMs = ingressLimit - (performance.now() - ingressStarted);
    if (ingressMs <= 0) {
      cancel();
      return;
    }
    return respond(
      stream,
      busy ? turnlessService(service, turn.collect) : service,
      peer,
      controller.signal,
      check,
      cancel,
      { ...limits, ...ingressFor(open, ingressMs, ingressLimit), progress },
      busy ? UNMETERED : quota,
    );
  });
  try {
    await operation;
  } catch {
    cancel();
  } finally {
    timer.close();
    external.removeEventListener('abort', disconnect);
    release?.();
  }
}
// The service with each execution handed the probe of its connection's path, as free execution does.
export function routedBatchService(
  service: BatchChannelService,
  route: RouteProbe,
): BatchChannelService {
  return {
    ...service,
    exchange: (request, peer, signal, onDelta, blocks, blockMode, _, ...rest) =>
      service.exchange(
        request,
        peer,
        signal,
        onDelta,
        blocks,
        blockMode,
        route,
        ...rest,
      ),
  };
}
export function handleBatchChannelConnection(
  connection: Connection,
  service: BatchChannelService,
  signal: AbortSignal,
  enter: (signal: AbortSignal) => BatchTurn | Promise<BatchTurn>,
  isClosed: () => boolean,
  allowed: () => boolean,
  quota: ExecutionQuota,
  blocks = false,
  first?: BiStream,
) {
  const controller = new AbortController();
  const current = AbortSignal.any([signal, controller.signal]);
  const routed = routedBatchService(service, () => selectedRoute(connection));
  void connection.closed().then(
    () => controller.abort(),
    () => controller.abort(),
  );
  return handleIrohConnection(
    connection,
    (stream) =>
      serveBatchChannelStream(
        stream,
        routed,
        connection.remoteId().toString(),
        () => connection.close(HTTP_OVER_IROH.streamCloseCode, []),
        current,
        enter,
        allowed,
        { blocks },
        quota,
      ),
    isClosed,
    { receiveBytes: BATCH_IO.receiveBytes, first },
  );
}
