import { WITHDRAW_STEPS } from '@gyblos/payments-upto';
import {
  BatchRecoveryError,
  WITHDRAW_PHASES,
  type BatchRecoveryResult,
} from '@gyblos/payments-upto/batch-session';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  diagnosticCause,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import {
  NODE_ERROR_CODES,
  BUYER_WITHDRAW_DIAGNOSTICS as WITHDRAW,
} from './constants';
import { NodeError } from './errors';

const PHASES = [WITHDRAW.setupPhase, ...Object.values(WITHDRAW_PHASES)];
const CODES = [
  ...Object.values(SESSION_CODES),
  ...Object.values(NODE_ERROR_CODES),
  WITHDRAW.unknownCode,
];
const EXPECTED: readonly string[] = [
  SESSION_CODES.INVALID,
  SESSION_CODES.BINDING,
  SESSION_CODES.BUSY,
  SESSION_CODES.CLOSED,
  SESSION_CODES.LIMIT,
];
function typedCode(error: unknown) {
  if (error instanceof PaymentSessionError || error instanceof NodeError)
    return CODES.find((code) => code === error.code);
}

export function buyerWithdrawDiagnostics(sink: DiagnosticSink | undefined) {
  const channel = createDiagnostics({
    component: WITHDRAW.component,
    operation: WITHDRAW.operation,
    phases: PHASES,
    codes: CODES,
    sink,
  });
  return async <T>(
    work: (reportFailure: (result: BatchRecoveryResult) => void) => Promise<T>,
  ): Promise<T> => {
    const operation = channel.start();
    try {
      return await work((result) => {
        const code = result.failure ?? SESSION_CODES.UNAVAILABLE;
        operation.report({
          phase: result.failurePhase ?? WITHDRAW_PHASES.POOL,
          code,
          level:
            result.step === WITHDRAW_STEPS.FAILED && !EXPECTED.includes(code)
              ? DIAGNOSTIC_LEVELS.ERROR
              : DIAGNOSTIC_LEVELS.WARN,
        });
      });
    } catch (error) {
      try {
        const code = typedCode(error) ?? WITHDRAW.unknownCode;
        operation.report({
          phase:
            error instanceof BatchRecoveryError
              ? error.phase
              : WITHDRAW.setupPhase,
          code,
          level: EXPECTED.includes(code)
            ? DIAGNOSTIC_LEVELS.WARN
            : DIAGNOSTIC_LEVELS.ERROR,
          cause: diagnosticCause(
            error instanceof BatchRecoveryError && error.cause !== undefined
              ? error.cause
              : error,
          ),
        });
      } catch {}
      throw error;
    }
  };
}
