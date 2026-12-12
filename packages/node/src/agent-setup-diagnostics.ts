import {
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
} from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import { AGENT_SETUP_DIAGNOSTICS } from './agent-setup-constants';

export type AgentSetupCleanupPhase =
  (typeof AGENT_SETUP_DIAGNOSTICS.phases)[keyof typeof AGENT_SETUP_DIAGNOSTICS.phases];
export type CleanupReport = (phase: AgentSetupCleanupPhase) => void;

export function cleanupReport(sink: DiagnosticSink | undefined): CleanupReport {
  return (phase) => {
    try {
      createDiagnostics({
        component: AGENT_SETUP_DIAGNOSTICS.component,
        operation: AGENT_SETUP_DIAGNOSTICS.operation,
        phases: Object.values(AGENT_SETUP_DIAGNOSTICS.phases),
        codes: Object.values(AGENT_SETUP_DIAGNOSTICS.codes),
        sink,
      })
        .start()
        .report({
          phase,
          code: AGENT_SETUP_DIAGNOSTICS.codes.CLEANUP_FAILED,
          level: DIAGNOSTIC_LEVELS.WARN,
          outcome: DIAGNOSTIC_OUTCOMES.CLEANUP_FAILURE,
        });
    } catch {
      return;
    }
  };
}
