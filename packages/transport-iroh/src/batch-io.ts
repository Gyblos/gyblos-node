import {
  AGENT_REQUEST_LIMITS,
  BATCH_METHODS,
  batchFail,
  requiresAgentLimits,
  type BatchChannelRequest,
  type BatchExecutionRequest,
} from '@gyblos/protocol/batch-channel';
// Drains native session I/O and checks cancellation between prefix, body and EOF; no policy.
import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import { ControlFrameReader } from '@gyblos/protocol/control-framing';
import { controlFail } from '@gyblos/protocol/control-validation';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { IROH_DEADLINES } from './constants';
import type { ControlStream } from './control-io';
import { withDeadline } from './deadline';

export async function readBatchFrame(
  stream: ControlStream,
  maximum: number,
  check: () => void,
) {
  const value = await readBatchMessage(stream, maximum, check);
  const trailing = await stream.recv.read(1);
  check();
  if (trailing.length) return controlFail();
  return value;
}
export async function readBatchMessage(
  stream: ControlStream,
  maximum: number,
  check: () => void,
) {
  const reader = new ControlFrameReader(maximum);
  check();
  const prefix = Uint8Array.from(
    await stream.recv.readExact(CONTROL_LIMITS.prefixBytes),
  );
  check();
  reader.push(prefix);
  const length = new DataView(prefix.buffer).getUint32(0);
  const body = await stream.recv.readExact(length);
  check();
  reader.push(Uint8Array.from(body));
  return reader.finish();
}
export async function batchDeadline<T>(
  operation: Promise<T>,
  milliseconds: number,
  cancel: () => void,
): Promise<T> {
  try {
    return await withDeadline(operation, milliseconds, cancel);
  } finally {
    await operation.catch(() => undefined);
  }
}

export function engineProgress(
  request: BatchChannelRequest,
  publish: () => Promise<void>,
) {
  if (
    request.method !== BATCH_METHODS.EXECUTE ||
    !requiresAgentLimits(request.params.input)
  )
    return undefined;
  let next = 0;
  return async () => {
    const now = performance.now();
    if (now < next) return;
    next = now + IROH_DEADLINES.engineProgressMs;
    await publish();
  };
}

export function clientProgress(
  request: BatchChannelRequest,
  refresh: () => void,
  onProgress?: (request: BatchExecutionRequest) => void,
) {
  const execution =
    request.method === BATCH_METHODS.EXECUTE ? request.params : undefined;
  const extended = !!execution && requiresAgentLimits(execution.input);
  let frames = 0;
  const renew = () => {
    refresh();
    if (execution) onProgress?.(execution);
  };
  return {
    text: renew,
    frame() {
      frames++;
      if (!extended || frames > AGENT_REQUEST_LIMITS.progressFrames)
        return batchFail(SESSION_CODES.LIMIT);
      renew();
    },
  };
}
