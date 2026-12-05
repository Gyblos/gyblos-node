import { DIAGNOSTIC_OUTCOMES } from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  diagnosticCause,
} from '@gyblos/runtime/diagnostics';

import {
  MODEL_VERIFIER_CODES,
  MODEL_VERIFIER_OUTPUT_DIAGNOSTICS,
  ModelVerifierError,
  PROBE_DIAGNOSTICS,
} from './constants';

export function probeDiagnostics() {
  return createDiagnostics({
    component: MODEL_VERIFIER_OUTPUT_DIAGNOSTICS.component,
    operation: PROBE_DIAGNOSTICS.operation,
    phases: Object.values(PROBE_DIAGNOSTICS.phases),
    codes: Object.values(MODEL_VERIFIER_CODES),
    sink: (record) => console.error(JSON.stringify(record)),
  }).start();
}

export async function observeProbe<T>(
  phase:
    | typeof PROBE_DIAGNOSTICS.phases.read
    | typeof PROBE_DIAGNOSTICS.phases.sample,
  run: () => Promise<T>,
) {
  const diagnostic = probeDiagnostics();
  try {
    return await run();
  } catch (error) {
    diagnostic.report({
      phase,
      code:
        error instanceof ModelVerifierError
          ? error.code
          : MODEL_VERIFIER_CODES.INTERNAL,
      cause: diagnosticCause(error),
      outcome: DIAGNOSTIC_OUTCOMES.FAILURE,
    });
    throw error;
  }
}
