// Private test-process envelopes and sanitized state; never transport keys or inference content.
import assert from 'node:assert/strict';

import {
  parseUptoWithdrawalAttempt,
  type UptoWithdrawalAttempt,
} from 'x402-upto-metered';

import {
  PAYMENT_CHANNEL_STATES,
  type PaymentChannelState,
} from '@gyblos/protocol/constants';

import { crashObject } from './channel-crash-rpc';

export interface CrashState {
  channelId: string | null;
  state: PaymentChannelState;
  chargedAtomic: string | null;
  withdrawal?: UptoWithdrawalAttempt;
}
export interface CrashProof {
  chargedAtomic: string | null;
  refundedAtomic: string | null;
}
export interface CrashReply {
  unavailable?: boolean;
  runtimeBlockedBefore: boolean;
  entry: CrashState | null;
  financial: CrashProof | null;
  runtimeBlocked: boolean;
  startupBlocked: boolean;
}

export function parseCrashState(raw: unknown): CrashState | null {
  if (raw === null) return null;
  const value = crashObject(raw);
  assert.ok(value.channelId === null || typeof value.channelId === 'string');
  assert.ok(
    value.chargedAtomic === null || typeof value.chargedAtomic === 'string',
  );
  const state = Object.values(PAYMENT_CHANNEL_STATES).find(
    (item) => item === value.state,
  );
  assert.ok(state);
  return {
    channelId: value.channelId,
    state,
    chargedAtomic: value.chargedAtomic,
    ...(value.withdrawal
      ? { withdrawal: parseUptoWithdrawalAttempt(value.withdrawal) }
      : {}),
  };
}

export function parseCrashReply(raw: unknown): CrashReply {
  const value = crashObject(raw);
  assert.ok(
    typeof value.runtimeBlockedBefore === 'boolean' &&
      typeof value.runtimeBlocked === 'boolean' &&
      typeof value.startupBlocked === 'boolean',
  );
  const proof = value.financial === null ? null : crashObject(value.financial);
  assert.ok(
    proof === null ||
      ((proof.chargedAtomic === null ||
        typeof proof.chargedAtomic === 'string') &&
        (proof.refundedAtomic === null ||
          typeof proof.refundedAtomic === 'string')),
  );
  return {
    ...(value.unavailable === true ? { unavailable: true } : {}),
    runtimeBlockedBefore: value.runtimeBlockedBefore,
    entry: parseCrashState(value.entry),
    financial: proof
      ? {
          chargedAtomic:
            proof.chargedAtomic === null ? null : String(proof.chargedAtomic),
          refundedAtomic:
            proof.refundedAtomic === null ? null : String(proof.refundedAtomic),
        }
      : null,
    runtimeBlocked: value.runtimeBlocked,
    startupBlocked: value.startupBlocked,
  };
}
