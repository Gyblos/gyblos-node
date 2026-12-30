import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchDeadline, batchMessage } from './batch-io';
import { BATCH_IO, IROH_DEADLINES } from './constants';
import type { ControlStream } from './control-io';

export interface IngressLimits {
  ingressMs?: number;
  pieceMs?: number;
  ingressBytesPerMs?: number;
  ingressTotalMs?: number;
}
export const ingressFor = (
  channelOpen: boolean | undefined,
  ingressMs: number,
  pieceMs: number,
): IngressLimits =>
  channelOpen
    ? { ingressMs, pieceMs }
    : { ingressMs, ingressTotalMs: ingressMs };
export function ingressTime(
  {
    ingressMs = IROH_DEADLINES.ingressMs,
    pieceMs = ingressMs,
    ingressBytesPerMs = BATCH_IO.ingressBytesPerMs,
    ingressTotalMs = BATCH_IO.ingressTotalMs,
  }: IngressLimits,
  received: () => number,
  now: () => number = () => performance.now(),
) {
  const started = now();
  return () => {
    const later = Math.max(0, received() - BATCH_IO.pieceBytes);
    const allowed = Math.min(
      ingressTotalMs,
      ingressMs + later / ingressBytesPerMs,
    );
    return Math.min(pieceMs, allowed - (now() - started));
  };
}

export async function readBatchRequest(
  stream: ControlStream,
  check: () => void,
  cancel: (reason?: Error) => void,
  limits: IngressLimits & { blocks?: boolean },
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
