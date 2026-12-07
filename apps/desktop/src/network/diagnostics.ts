import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { desktopDiagnostics } from '../desktop-diagnostics';
import { NETWORK_DIAGNOSTICS, type NetworkPhase } from './model';

const PHASE_CODES = {
  [NETWORK_DIAGNOSTICS.phases.SAVE]: NETWORK_DIAGNOSTICS.codes.SAVE_FAILED,
  [NETWORK_DIAGNOSTICS.phases.OPEN]: NETWORK_DIAGNOSTICS.codes.OPEN_FAILED,
  [NETWORK_DIAGNOSTICS.phases.RELOAD]: NETWORK_DIAGNOSTICS.codes.RELOAD_FAILED,
} as const;
export function networkFailure(sink: DiagnosticSink | undefined) {
  const report = desktopDiagnostics({
    component: NETWORK_DIAGNOSTICS.component,
    operation: NETWORK_DIAGNOSTICS.operation,
    phases: Object.values(NETWORK_DIAGNOSTICS.phases),
    codes: Object.values(NETWORK_DIAGNOSTICS.codes),
    sink,
  });
  return (phase: NetworkPhase) =>
    report(phase, PHASE_CODES[phase], DIAGNOSTIC_LEVELS.ERROR);
}
