import {
  DIAGNOSTIC_LEVELS as D,
  DIAGNOSTIC_OUTCOMES as O,
} from '@gyblos/runtime/constants';
import { createDiagnostics } from '@gyblos/runtime/diagnostics';

import { DIAGNOSTICS as DIAG } from '../constants';

const diagnostics = createDiagnostics({
  component: DIAG.component,
  operation: DIAG.operation,
  phases: Object.values(DIAG.phase),
  codes: [DIAG.code],
  sink: (record) => {
    process.stderr.write(JSON.stringify(record) + '\n');
  },
});
export function fault(phase: (typeof DIAG.phase)[keyof typeof DIAG.phase]) {
  diagnostics.start().report({
    code: DIAG.code,
    phase,
    level: D.WARN,
    outcome: phase === DIAG.phase.CLOSE ? O.CLEANUP_FAILURE : O.FAILURE,
  });
}
