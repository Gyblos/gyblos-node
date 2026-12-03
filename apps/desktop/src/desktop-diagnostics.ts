import type { DiagnosticLevel } from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

export function desktopDiagnostics<
  const P extends string,
  const C extends string,
>(options: {
  component: string;
  operation: string;
  phases: readonly P[];
  codes: readonly C[];
  sink: DiagnosticSink | undefined;
}) {
  const channel = createDiagnostics(options);
  return (phase: P, code: C, level: DiagnosticLevel) => {
    try {
      channel.start().report({ phase, code, level });
    } catch {
      return;
    }
  };
}
