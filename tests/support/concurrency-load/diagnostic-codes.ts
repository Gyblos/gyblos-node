import { ROLE_FILES } from '@gyblos/config';
import { rolePathIn, type HomeEnvironment } from '@gyblos/config/home';
import { type P2PRole } from '@gyblos/protocol/constants';
import {
  DIAGNOSTIC_FORMAT,
  DIAGNOSTIC_LEVELS,
} from '@gyblos/runtime/constants';
import { readDiagnostics } from '@gyblos/runtime/diagnostics';

export async function diagnosticCodes(
  homes: readonly { environment: HomeEnvironment; role: P2PRole }[],
) {
  const counts: Record<string, number> = {};
  for (const { environment, role } of homes) {
    const records = await readDiagnostics(
      rolePathIn(environment, role, ROLE_FILES.diagnostics),
      { level: DIAGNOSTIC_LEVELS.WARN, limit: DIAGNOSTIC_FORMAT.maxRecords },
    ).catch(() => null);
    if (!records) counts[`${role} unreadable`] = 1;
    for (const record of records ?? []) {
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
  }
  return counts;
}
