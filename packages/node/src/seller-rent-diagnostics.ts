import {
  SELLER_RENT_PHASES,
  type SellerRentFailure,
} from '@gyblos/payments-upto/batch-rent-reclaim';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  diagnosticCause,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import { SELLER_RENT_DIAGNOSTICS as RENT } from './constants';

const RECORDS = {
  [SELLER_RENT_PHASES.SCAN]: {
    code: RENT.codes.scanFailed,
    level: DIAGNOSTIC_LEVELS.ERROR,
  },
  [SELLER_RENT_PHASES.RECLAIM]: {
    code: RENT.codes.reclaimFailed,
    level: DIAGNOSTIC_LEVELS.WARN,
  },
  [SELLER_RENT_PHASES.ABANDON]: {
    code: RENT.codes.abandoned,
    level: DIAGNOSTIC_LEVELS.WARN,
  },
  [SELLER_RENT_PHASES.RECORD]: {
    code: RENT.codes.recordFailed,
    level: DIAGNOSTIC_LEVELS.ERROR,
  },
  [SELLER_RENT_PHASES.SWEEP]: {
    code: RENT.codes.sweepFailed,
    level: DIAGNOSTIC_LEVELS.ERROR,
  },
} as const;

export function sellerRentDiagnostics(sink: DiagnosticSink | undefined) {
  const operation = createDiagnostics({
    component: RENT.component,
    operation: RENT.operation,
    phases: Object.values(SELLER_RENT_PHASES),
    codes: Object.values(RENT.codes),
    sink,
  });
  return (failure: SellerRentFailure) => {
    const { code, level } = RECORDS[failure.phase];
    operation.start().report({
      phase: failure.phase,
      code,
      level,
      cause: diagnosticCause(failure.error),
    });
  };
}
