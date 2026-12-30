// Transfers one bounded control frame including EOF. No HTTP forwarding or policy lives here.
import { CONTROL_CODES, CONTROL_LIMITS } from '@gyblos/protocol/constants';
import {
  ControlFrameReader,
  encodeControlFrame,
} from '@gyblos/protocol/control-framing';
import { ControlError, controlFail } from '@gyblos/protocol/control-validation';
import type { PeerStream as BiStream } from '@gyblos/protocol/peer';
import { idleTimeout } from '@gyblos/runtime/idle-timeout';

export interface ControlStream {
  recv: Pick<BiStream['recv'], 'readExact' | 'read'> &
    Partial<Pick<BiStream['recv'], 'stop'>>;
  send: Pick<BiStream['send'], 'writeAll' | 'finish'> &
    Partial<Pick<BiStream['send'], 'reset'>>;
}
export class ResponseWriteError extends Error {}
export async function writeResponseFrame(
  stream: ControlStream,
  bytes: Uint8Array,
) {
  try {
    await stream.send.writeAll([...bytes]);
  } catch (cause) {
    throw new ResponseWriteError('Response write failed', { cause });
  }
}
export async function readControlFrame(stream: ControlStream, maximum: number) {
  const reader = new ControlFrameReader(maximum);
  const prefix = Uint8Array.from(
    await stream.recv.readExact(CONTROL_LIMITS.prefixBytes),
  );
  reader.push(prefix); // Reject declared size before requesting/allocating its body.
  const length = new DataView(prefix.buffer).getUint32(0);
  reader.push(Uint8Array.from(await stream.recv.readExact(length)));
  if ((await stream.recv.read(1)).length) return controlFail();
  return reader.finish();
}
export async function writeControlFrame(
  stream: ControlStream,
  value: unknown,
  maximum: number,
) {
  await stream.send.writeAll([...encodeControlFrame(value, maximum)]);
  await stream.send.finish();
}
export async function controlDeadline<T>(
  run: (signal: AbortSignal, progress: () => void) => Promise<T>,
  milliseconds: number,
  cancel: () => void,
  external?: AbortSignal,
): Promise<T> {
  // Fail before building the race: a rejection created with no reader would crash the process.
  if (external?.aborted) {
    cancel();
    return controlFail(CONTROL_CODES.CANCELLED);
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof idleTimeout> | undefined;
  let abort = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => {
      if (controller.signal.aborted) return;
      controller.abort();
      cancel();
      reject(new ControlError(CONTROL_CODES.CANCELLED));
    };
    external?.addEventListener('abort', abort, { once: true });
    timer = idleTimeout(abort, milliseconds);
  });
  try {
    return await Promise.race([
      run(controller.signal, () => timer?.refresh()),
      cancelled,
    ]);
  } finally {
    timer?.close();
    external?.removeEventListener('abort', abort);
  }
}
