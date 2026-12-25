import { BATCH_IO, IROH_DEADLINES } from './constants';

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
