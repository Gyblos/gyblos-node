// One content-free local record per failed seller channel operation, for `gyblos logs`. Error text can
// hold transactions, addresses or RPC URLs, so only a catalog code is kept: a typed error's code, or the
// payment SDK's error name found on the error or its cause (a session layer may replace it with a
// generic code and keep it as the cause).
import { AsyncLocalStorage } from 'node:async_hooks';

import {
  BATCH_SDK_DIAGNOSTIC_CODES,
  BATCH_SETTLE_CHAIN_ERRORS,
  batchSdkDiagnosticCode,
  batchSdkSettleDetail,
  OPENING_RELEASE_FAILED,
  SELLER_CHAIN_STALE,
} from '@gyblos/payments-upto/batch-session';
import {
  BATCH_METHODS,
  BatchChannelError,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import {
  ENGINE_ERROR_CODES,
  PAYMENT_ERROR_CODES,
} from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { PaymentError } from '@gyblos/protocol/payment';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import {
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
} from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  diagnosticCause,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import {
  SELLER_CHANNEL_DIAGNOSTICS as CHANNEL,
  SELLER_ENGINE_FAILURE,
  SELLER_UNBILLED_RELEASE_FAILED,
} from './constants';

export type SellerChannelOperation =
  | BatchChannelRequest['method']
  | typeof CHANNEL.resumeBlock
  | typeof CHANNEL.topUp;
const EXECUTION_PHASES = [
  CHANNEL.modelPhase,
  CHANNEL.streamPhase,
  CHANNEL.writerPhase,
] as const;
type ExecutionPhase = (typeof EXECUTION_PHASES)[number];
const executing = new AsyncLocalStorage<{ phase?: ExecutionPhase }>();

export function sellerModelFailed() {
  const attempt = executing.getStore();
  if (attempt) attempt.phase ??= CHANNEL.modelPhase;
}

export function sellerStep<T>(phase: ExecutionPhase, work: () => Promise<T>) {
  const attempt = executing.getStore();
  if (!attempt) return work();
  const failed = () => {
    attempt.phase ??= phase;
  };
  try {
    const result = work();
    void Promise.resolve(result).catch(failed);
    return result;
  } catch (error) {
    failed();
    throw error;
  }
}

const CODES = [
  ...Object.values(SESSION_CODES),
  ...Object.values(PAYMENT_ERROR_CODES),
  ...Object.values(PAID_EXECUTION_CODES),
  ...Object.values(ENGINE_ERROR_CODES),
  ...BATCH_SDK_DIAGNOSTIC_CODES,
  CHANNEL.unknownCode,
  CHANNEL.releaseFailedCode,
  CHANNEL.unbilledReleaseFailedCode,
  CHANNEL.chainStaleCode,
];
const RELEASE_FAILURES = [
  [OPENING_RELEASE_FAILED, CHANNEL.releaseFailedCode],
  [SELLER_UNBILLED_RELEASE_FAILED, CHANNEL.unbilledReleaseFailedCode],
] as const;
// Refusals a buyer can cause on purpose stay below the failures that need the operator.
const EXPECTED: readonly string[] = [
  SESSION_CODES.INVALID,
  SESSION_CODES.BINDING,
  SESSION_CODES.BUSY,
  SESSION_CODES.CLOSED,
  SESSION_CODES.LIMIT,
  SESSION_CODES.REQUEST_DECLINED,
  PAID_EXECUTION_CODES.BUDGET_EXHAUSTED,
  PAID_EXECUTION_CODES.UNSUPPORTED,
];
function typedCode(error: unknown) {
  if (
    error instanceof PaymentSessionError &&
    Object.getOwnPropertyDescriptor(error, SELLER_CHAIN_STALE)?.value === true
  )
    return CHANNEL.chainStaleCode;
  if (
    error instanceof PaymentSessionError ||
    error instanceof PaymentError ||
    error instanceof BatchChannelError
  )
    return CODES.find((code) => code === error.code);
}

function engineFailureCode(error: unknown) {
  if (!(error instanceof BatchChannelError)) return undefined;
  const failure: unknown = Object.getOwnPropertyDescriptor(
    error,
    SELLER_ENGINE_FAILURE,
  )?.value;
  return Object.values(ENGINE_ERROR_CODES).find((code) => code === failure);
}

export function undeliveredUnbilledReport(sink: DiagnosticSink | undefined) {
  const { component, phase, undeliveredUnbilledCode: code } = CHANNEL;
  const diagnostics = createDiagnostics({
    component,
    operation: BATCH_METHODS.EXECUTE,
    phases: [phase],
    codes: [code],
    sink,
  });
  let reported = false;
  return () => {
    if (reported) return;
    reported = true;
    diagnostics.start().report({
      phase,
      code,
      level: DIAGNOSTIC_LEVELS.WARN,
      outcome: DIAGNOSTIC_OUTCOMES.SUCCESS,
    });
  };
}

export function sellerChannelDiagnostics(sink: DiagnosticSink | undefined) {
  const byOperation = new Map<
    SellerChannelOperation,
    ReturnType<typeof create>
  >();
  const create = (operation: SellerChannelOperation) =>
    createDiagnostics({
      component: CHANNEL.component,
      operation,
      phases: [CHANNEL.phase, ...EXECUTION_PHASES],
      codes: CODES,
      chainErrors: Object.values(BATCH_SETTLE_CHAIN_ERRORS),
      sink,
    });
  // Runs one operation and records its failure; the error is rethrown unchanged.
  return async <T>(
    operation: SellerChannelOperation,
    work: () => Promise<T>,
  ): Promise<T> => {
    if (!sink) return work();
    if (!byOperation.has(operation))
      byOperation.set(operation, create(operation));
    const report = byOperation.get(operation)!.start();
    const attempt: { phase?: ExecutionPhase } = {};
    try {
      return await (operation === BATCH_METHODS.EXECUTE
        ? executing.run(attempt, work)
        : work());
    } catch (error) {
      try {
        const code =
          batchSdkDiagnosticCode(error) ??
          typedCode(error) ??
          CHANNEL.unknownCode;
        report.report({
          phase: attempt.phase ?? CHANNEL.phase,
          code,
          level: EXPECTED.includes(code)
            ? DIAGNOSTIC_LEVELS.WARN
            : DIAGNOSTIC_LEVELS.ERROR,
          cause: diagnosticCause(error),
          ...batchSdkSettleDetail(error),
        });
        const engine = engineFailureCode(error);
        if (engine)
          report.report({
            phase: attempt.phase ?? CHANNEL.phase,
            code: engine,
            level: DIAGNOSTIC_LEVELS.ERROR,
          });
        // The opening's release was not written: a second record says why the channel stays blocked.
        for (const [marker, cleanup] of RELEASE_FAILURES)
          if (
            error &&
            typeof error === 'object' &&
            Object.getOwnPropertyDescriptor(error, marker)?.value === true
          )
            report.report({
              phase: CHANNEL.phase,
              code: cleanup,
              level: DIAGNOSTIC_LEVELS.ERROR,
            });
      } catch {
        /* Logging never changes the operation's outcome. */
      }
      throw error;
    }
  };
}
