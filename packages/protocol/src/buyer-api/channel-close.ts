import {
  controlAddress,
  controlAtomic,
  controlObject,
  controlRefundLost,
} from '../control-validation';
import type { SettledAmounts } from '../payment-session';
import { SESSION_CODES } from '../sessions/constants';
import { BUYER_SIDECAR } from './constants';

export const CHANNEL_CLOSE_FAILURES = [
  SESSION_CODES.BUSY,
  SESSION_CODES.UNVERIFIED,
  SESSION_CODES.OPENING_PENDING,
  SESSION_CODES.INVALID,
  SESSION_CODES.UNAVAILABLE,
] as const;
export type ChannelCloseFailure = (typeof CHANNEL_CLOSE_FAILURES)[number];
export type ChannelCloseReply =
  | {
      channelId: string;
      settlement: SettledAmounts | null;
    }
  | { code: ChannelCloseFailure };

export function channelCloseFailure(value: unknown): ChannelCloseFailure {
  return (
    CHANNEL_CLOSE_FAILURES.find((code) => code === value) ??
    SESSION_CODES.UNAVAILABLE
  );
}
function settlement(value: unknown): SettledAmounts | null {
  if (value === null) return null;
  const lost = controlRefundLost(value);
  const row = controlObject(value, [
    'chargedAtomic',
    'refundedAtomic',
    ...lost.keys,
  ]);
  return {
    chargedAtomic: controlAtomic(row.chargedAtomic),
    refundedAtomic:
      row.refundedAtomic === null ? null : controlAtomic(row.refundedAtomic),
    ...lost.field,
  };
}
export function parseChannelCloseReply(
  value: unknown,
  id: string,
): ChannelCloseReply | null | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    !('kind' in value) ||
    value.kind !== BUYER_SIDECAR.CHANNEL_CLOSED ||
    !('id' in value) ||
    value.id !== id
  )
    return undefined;
  try {
    if ('code' in value) {
      const row = controlObject(value, ['kind', 'id', 'code']);
      const code = CHANNEL_CLOSE_FAILURES.find((item) => item === row.code);
      return code ? { code } : null;
    }
    const row = controlObject(value, ['kind', 'id', 'channelId', 'settlement']);
    return {
      channelId: controlAddress(row.channelId),
      settlement: settlement(row.settlement),
    };
  } catch {
    return null;
  }
}
