import {
  PAYMENT_ERROR_CODES,
  type PaymentErrorCode,
} from '@gyblos/protocol/constants';
import { PaymentError } from '@gyblos/protocol/payment';
import {
  PaymentSessionError,
  SESSION_CODES,
  type SessionCode,
} from '@gyblos/protocol/payment-session';

import { WITHDRAW_PHASES, type WithdrawPhase } from './constants';

export class BatchRecoveryError extends PaymentSessionError {
  constructor(
    readonly phase: WithdrawPhase,
    code: SessionCode = SESSION_CODES.UNVERIFIED,
    options?: { cause?: unknown },
  ) {
    super(code, options);
    this.name = 'BatchRecoveryError';
  }
}
export class BatchRecoveryUncheckedError extends BatchRecoveryError {
  constructor(cause: unknown) {
    super(WITHDRAW_PHASES.OPENING, SESSION_CODES.UNAVAILABLE, { cause });
    this.name = 'BatchRecoveryUncheckedError';
  }
}
export function recoveryFail(phase: WithdrawPhase, code: SessionCode): never {
  throw new BatchRecoveryError(phase, code);
}
export function recoveryFailure(phase: WithdrawPhase, error: unknown): never {
  if (error instanceof BatchRecoveryError) throw error;
  throw new BatchRecoveryError(
    phase,
    error instanceof PaymentSessionError
      ? error.code
      : SESSION_CODES.UNAVAILABLE,
    { cause: error },
  );
}
export async function recoveryBoundary<T>(
  phase: WithdrawPhase,
  work: () => Promise<T> | T,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    recoveryFailure(phase, error);
  }
}
