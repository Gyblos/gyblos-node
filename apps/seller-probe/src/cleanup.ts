import { DIAGNOSTIC_OUTCOMES } from '@gyblos/runtime/constants';
import { withDiagnosticCleanup } from '@gyblos/runtime/diagnostic-cleanup';
import {
  createDiagnostics,
  diagnosticCause,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import { SELLER_PROBE_CODES, SELLER_PROBE_DIAGNOSTICS } from './constants';

async function closeAll(closers: readonly (() => Promise<unknown>)[]) {
  const failures: unknown[] = [];
  for (const close of closers)
    await close().catch((error: unknown) => failures.push(error));
  if (failures.length) throw failures[0];
}

export function withProbeCleanup<T>(
  run: () => Promise<T>,
  closers: readonly (() => Promise<unknown>)[],
  sink: DiagnosticSink,
): Promise<T> {
  const diagnostics = createDiagnostics({
    ...SELLER_PROBE_DIAGNOSTICS,
    phases: Object.values(SELLER_PROBE_DIAGNOSTICS.phases),
    codes: [SELLER_PROBE_CODES.CLEANUP_FAILED],
    sink,
  }).start();
  return withDiagnosticCleanup(
    run,
    () => closeAll(closers),
    (error) =>
      diagnostics.report({
        phase: SELLER_PROBE_DIAGNOSTICS.phases.cleanup,
        code: SELLER_PROBE_CODES.CLEANUP_FAILED,
        cause: diagnosticCause(error),
        outcome: DIAGNOSTIC_OUTCOMES.CLEANUP_FAILURE,
      }),
  );
}
