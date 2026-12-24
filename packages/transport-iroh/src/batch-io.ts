// Drains native session I/O and checks cancellation between prefix, body and EOF; no policy.
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import { ControlFrameReader } from '@gyblos/protocol/control-framing';
import { controlFail } from '@gyblos/protocol/control-validation';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { BATCH_IO } from './constants';
import {
  ResponseWriteError,
  writeResponseFrame,
  type ControlStream,
} from './control-io';
import { withDeadline } from './deadline';

export class BatchWriteResetError extends BatchChannelError {
  constructor() {
    super(PAID_EXECUTION_CODES.CANCELLED);
    this.name = 'BatchWriteResetError';
  }
}
export class BatchReadResetError extends BatchChannelError {
  constructor() {
    super(PAID_EXECUTION_CODES.CANCELLED);
    this.name = 'BatchReadResetError';
  }
}
export async function readBatchReset<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    if (error instanceof BatchChannelError) throw error;
    throw new BatchReadResetError();
  }
}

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
async function readBatchMessage(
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
export function batchMessage(
  stream: ControlStream,
  maximum: number,
  check: () => void,
) {
  const reader = new ControlFrameReader(maximum);
  let missing: number | undefined;
  let received = 0;
  const take = async (size: number) => {
    check();
    const bytes = Uint8Array.from(await stream.recv.readExact(size));
    check();
    reader.push(bytes);
    return bytes;
  };
  return {
    async read() {
      missing ??= new DataView(
        (await take(CONTROL_LIMITS.prefixBytes)).buffer,
      ).getUint32(0);
      const size = Math.min(missing, BATCH_IO.pieceBytes);
      await take(size);
      missing -= size;
      received += size;
      return missing > 0;
    },
    received: () => received,
    finish: () => reader.finish(),
  };
}
export async function writeBatchPieces(
  stream: ControlStream,
  bytes: Uint8Array,
  check: () => void,
) {
  for (let at = 0; at < bytes.length; at += BATCH_IO.pieceBytes) {
    if (at) check();
    await stream.send.writeAll([
      ...bytes.subarray(at, at + BATCH_IO.pieceBytes),
    ]);
  }
}
export async function writeBatchFrame(
  stream: ControlStream,
  bytes: Uint8Array,
) {
  try {
    await writeResponseFrame(stream, bytes);
  } catch (error) {
    if (error instanceof ResponseWriteError) throw new BatchWriteResetError();
    throw error;
  }
}
export async function batchDeadline<T>(
  operation: Promise<T>,
  milliseconds: number,
  cancel: (reason: Error) => void,
): Promise<T> {
  try {
    return await withDeadline(operation, milliseconds, () =>
      cancel(new BatchChannelError(PAID_EXECUTION_CODES.TIMEOUT)),
    );
  } finally {
    await operation.catch(() => undefined);
  }
}
