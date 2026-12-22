import { ROLE_FILES } from '@gyblos/config';
import { rolePathIn, type HomeEnvironment } from '@gyblos/config/home';
import { type P2PRole } from '@gyblos/protocol/constants';
import { readDiagnostics } from '@gyblos/runtime/diagnostics';

export async function diagnosticCodes(
  homes: readonly { environment: HomeEnvironment; role: P2PRole }[],
) {
  const counts: Record<string, number> = {};
  for (const { environment, role } of homes)
    for (const record of await readDiagnostics(
      rolePathIn(environment, role, ROLE_FILES.diagnostics),
    ).catch(() => [])) {
      if (record.level === 'info') continue;
      const key = [
        role,
        record.component,
        record.operation,
        record.phase,
        record.code,
        record.outcome,
      ].join(' ');
      counts[key] = (counts[key] ?? 0) + 1;
    }
  return counts;
}
