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

type Change = (totals: Map<string, number>, day: number) => boolean;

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

function budgetFile(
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
  async function update(change: Change) {
    const operation = diagnostics.start();
    try {
      await ensurePrivateDirectory(dirname(path));
      const lock = await acquireProcessLock(lockPath);
      try {
        const day = Math.floor(now() / FREE_EXECUTION_ADMISSION.utcDayMs);
        if (!Number.isSafeInteger(day) || day < 0) return undefined;
        const totals = await currentTotals(path, day);
        if (!change(totals, day)) return undefined;
        await lock.verify();
        await writePrivateFile(
          path,
          JSON.stringify({ day, totals: Object.fromEntries(totals) }),
          MAX_BYTES,
        );
        return day;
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
      return undefined;
    }
  }
  return (change: Change) => {
    const result = writing.then(() => update(change));
    writing = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

export function createPromotionBudget(
  ...options: Parameters<typeof budgetFile>
) {
  const queued = budgetFile(...options);
  return async (model: string, limit: number, amount: number) => {
    if (!positive(limit) || !positive(amount) || amount > limit)
      return undefined;
    const reserved = await queued((totals) => {
      const spent = totals.get(model) ?? 0;
      if (amount > limit - spent) return false;
      totals.set(model, spent + amount);
      return true;
    });
    if (reserved === undefined) return undefined;
    let held = amount;
    return async (unused: number) => {
      const returned = Math.min(unused, held);
      if (!positive(returned)) return;
      held -= returned;
      await queued((totals, day) => {
        const spent = (totals.get(model) ?? 0) - returned;
        if (day !== reserved || spent < 0) return false;
        if (spent) totals.set(model, spent);
        else totals.delete(model);
        return true;
      });
    };
  };
}
