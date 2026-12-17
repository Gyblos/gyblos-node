import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  diagnosticCause,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import {
  ARCHIVED_ABSENCE_DIAGNOSTICS as DIAGNOSTICS,
  ARCHIVED_ABSENCE_PHASES as PHASES,
} from './constants';

export function archivedAbsenceDiagnostics(sink: DiagnosticSink | undefined) {
  const operation = createDiagnostics({
    component: DIAGNOSTICS.component,
    operation: DIAGNOSTICS.operation,
    phases: Object.values(PHASES),
    codes: Object.values(DIAGNOSTICS.codes),
    sink,
  });
  return (error: unknown) => {
    operation.start().report({
      phase: PHASES.ACCOUNT,
      code: DIAGNOSTICS.codes.accountUnreadable,
      level: DIAGNOSTIC_LEVELS.WARN,
      cause: diagnosticCause(error),
    });
  };
}
