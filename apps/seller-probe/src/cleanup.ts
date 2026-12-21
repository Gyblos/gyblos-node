import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

export async function withProbeCleanup<T>(
  run: () => Promise<T>,
  closers: readonly (() => Promise<unknown>)[],
  sink: DiagnosticSink,
): Promise<T> {
  return run();
}
