import { dirname } from 'node:path';

import { ROLE_FILES, rolePathIn, type HomeEnvironment } from '@gyblos/config';
import { FREE_EXECUTION_ADMISSION } from '@gyblos/core/constants';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  createDiagnostics,
  diagnosticCause,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';
import {
  acquireProcessLock,
  ensurePrivateDirectory,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { PROMOTION_DIAGNOSTICS } from './constants';
import { NodeError } from './errors';

const MAX_BYTES = 65536;
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

async function currentTotals(path: string, day: number) {
  const data = await readPrivateFile(path, MAX_BYTES);
  const totals = new Map<string, number>();
  if (data === undefined) return totals;
  const row: unknown = JSON.parse(data);
  if (
    !row ||
    typeof row !== 'object' ||
    !('day' in row) ||
    !Number.isSafeInteger(row.day) ||
    typeof row.day !== 'number' ||
    row.day < 0 ||
    row.day > day ||
    !('totals' in row) ||
    !row.totals ||
    typeof row.totals !== 'object' ||
    Array.isArray(row.totals)
  )
    throw new NodeError(PROMOTION_DIAGNOSTICS.codes[0]);
  for (const [model, amount] of Object.entries(row.totals)) {
    if (!positive(amount)) throw new NodeError(PROMOTION_DIAGNOSTICS.codes[0]);
    if (row.day === day) totals.set(model, amount);
  }
  return totals;
}

export function createPromotionBudget(
  environment: HomeEnvironment,
  now: () => number,
  sink: DiagnosticSink,
) {
  const path = rolePathIn(
    environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.promotionBudget,
  );
  const lockPath = rolePathIn(
    environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.promotionBudgetLock,
  );
  const spec = PROMOTION_DIAGNOSTICS;
  const diagnostics = createDiagnostics({ ...spec, sink });
  let writing = Promise.resolve();
  async function reserve(model: string, limit: number, amount: number) {
    if (!positive(limit) || !positive(amount) || amount > limit) return false;
    const operation = diagnostics.start();
    try {
      await ensurePrivateDirectory(dirname(path));
      const lock = await acquireProcessLock(lockPath);
      try {
        const day = Math.floor(now() / FREE_EXECUTION_ADMISSION.utcDayMs);
        if (!Number.isSafeInteger(day) || day < 0) return false;
        const totals = await currentTotals(path, day);
        const spent = totals.get(model) ?? 0;
        if (amount > limit - spent) return false;
        totals.set(model, spent + amount);
        await lock.verify();
        await writePrivateFile(
          path,
          JSON.stringify({ day, totals: Object.fromEntries(totals) }),
          MAX_BYTES,
        );
        return true;
      } finally {
        await lock.release().catch((error: unknown) =>
          operation.report({
            phase: spec.phases[1],
            code: spec.codes[1],
            cause: diagnosticCause(error),
          }),
        );
      }
    } catch (error) {
      operation.report({
        phase: spec.phases[0],
        code: spec.codes[0],
        cause: diagnosticCause(error),
      });
      return false;
    }
  }
  return (model: string, limit: number, amount: number) => {
    const result = writing.then(() => reserve(model, limit, amount));
    writing = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}
