// Holds buyer-wide authority while recovering existing child sessions; credit requires verified transfers.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import {
  BATCH_POOL_FILES,
  batchPoolChannelPaths,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import { canonicalJson } from '@gyblos/protocol';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import {
  createDiagnostics,
  diagnosticCause,
} from '@gyblos/runtime/diagnostics';
import {
  acquireProcessLock,
  PrivateFileError,
} from '@gyblos/runtime/private-file';

import { batchOpeningAbsent } from './batch-opening-proof';
import {
  openPoolStore,
  poolChild,
  poolChildRecovery,
  poolPaths,
  readPool,
} from './batch-pool-store';
import type { PoolRow } from './batch-pool-types';
import {
  recoverBatchBuyer,
  type BatchRecoveryOptions,
  type BatchRecoveryResult,
} from './batch-recovery';
import { retiredBatchGeneration } from './batch-session-history';
import { priorBatchSpent, readBatchRecord } from './batch-session-state';
import type { BatchPaths } from './batch-session-types';
import {
  BATCH_POOL_DIAGNOSTICS,
  WITHDRAW_PHASES,
  WITHDRAW_STEPS,
} from './constants';
import { BatchRecoveryError, recoveryBoundary, recoveryFail } from './errors';

export async function recoverBatchPool(
  options: Omit<BatchRecoveryOptions, 'paths'> & {
    paths: BatchPoolPaths;
    channelId?: string;
  },
): Promise<BatchRecoveryResult[]> {
  try {
    return await recoverPoolEntries(options);
  } catch (error) {
    if (!(await catalogRefusal(options.paths, error))) throw error;
  }
  const discovered = await recoverJournalHints(options);
  try {
    const mode = (await priorSpentMismatch(options.paths))
      ? 'recovery'
      : 'strict';
    const results = await recoverPoolEntries(options, mode);
    const known = new Set(results.map((result) => result.channelId));
    return [
      ...results,
      ...discovered.filter((result) => !known.has(result.channelId)),
    ];
  } catch (error) {
    if (
      !discovered.some(
        (result) => result.channelId !== '' || result.failure === null,
      )
    )
      throw error;
    reportCatalogRefusal(options, error);
    return [...discovered, failureFor(error)];
  }
}

async function catalogRefusal(
  paths: BatchPoolPaths,
  error: unknown,
): Promise<boolean> {
  if (error instanceof BatchRecoveryError) {
    if (error.phase !== WITHDRAW_PHASES.POOL) return false;
    if (error.cause !== undefined) error = error.cause;
  }
  if (error instanceof PrivateFileError) {
    try {
      const lock = await acquireProcessLock(paths.lock);
      await lock.release();
      return true;
    } catch {
      return false;
    }
  }
  if (error instanceof SyntaxError) return true;
  if (!(error instanceof PaymentSessionError)) return false;
  return (
    error.code === SESSION_CODES.UNVERIFIED ||
    error.code === SESSION_CODES.INVALID ||
    error.code === SESSION_CODES.UNAVAILABLE
  );
}

async function journalHints(
  paths: BatchPoolPaths,
): Promise<{ hints: BatchPaths[]; failure?: BatchRecoveryResult }> {
  const hints: BatchPaths[] = [paths.legacy];
  try {
    for (const entry of await readdir(
      join(paths.directory, BATCH_POOL_FILES.channels),
      { withFileTypes: true },
    ))
      if (entry.isDirectory() && /^[a-f0-9]+$/.test(entry.name))
        hints.push(batchPoolChannelPaths(paths, entry.name));
    return { hints };
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return { hints };
    return { hints, failure: failureFor(error) };
  }
}

async function recoverJournalHints(
  options: Omit<BatchRecoveryOptions, 'paths'> & {
    paths: BatchPoolPaths;
    channelId?: string;
  },
): Promise<BatchRecoveryResult[]> {
  const { hints, failure } = await journalHints(options.paths);
  const results: BatchRecoveryResult[] = failure ? [failure] : [];
  for (const hint of hints) {
    let channelId = '';
    try {
      options.signal?.throwIfAborted();
      const ids = await hintChannelIds(hint);
      if (options.channelId !== undefined && !ids.includes(options.channelId))
        continue;
      for (const id of ids) {
        if (options.channelId !== undefined && id !== options.channelId)
          continue;
        channelId = id;
        const result = await recoverBatchBuyer({
          ...options,
          paths: hint,
          ...(id !== ids[0] ? { generationChannelId: id } : {}),
        });
        if (result) results.push(result);
      }
    } catch (error) {
      results.push(failureFor(error, channelId));
    }
  }
  return results;
}

async function hintChannelIds(paths: BatchPaths): Promise<string[]> {
  try {
    const record = await readBatchRecord(paths);
    if (!record) return [];
    return [
      record.channelId,
      ...(record.history ?? [])
        .filter((entry) => entry.retired)
        .map((entry) => entry.channelId),
    ];
  } catch {
    return [''];
  }
}

function reportCatalogRefusal(
  options: Omit<BatchRecoveryOptions, 'paths'>,
  error: unknown,
) {
  const cause =
    error instanceof BatchRecoveryError && error.cause !== undefined
      ? error.cause
      : error;
  createDiagnostics({
    component: BATCH_POOL_DIAGNOSTICS.component,
    operation: BATCH_POOL_DIAGNOSTICS.operation,
    phases: [BATCH_POOL_DIAGNOSTICS.phase],
    codes: [...Object.values(SESSION_CODES), BATCH_POOL_DIAGNOSTICS.code],
    sink: options.diagnostics,
  })
    .start()
    .report({
      phase: BATCH_POOL_DIAGNOSTICS.phase,
      code:
        cause instanceof PaymentSessionError
          ? cause.code
          : BATCH_POOL_DIAGNOSTICS.code,
      cause: diagnosticCause(cause),
    });
}

function failureFor(error: unknown, channelId = ''): BatchRecoveryResult {
  return {
    channelId,
    step: WITHDRAW_STEPS.FAILED,
    transaction: null,
    confirmed: false,
    retryAfterSeconds: null,
    settlement: null,
    failure:
      error instanceof PaymentSessionError
        ? error.code
        : SESSION_CODES.UNAVAILABLE,
    failurePhase:
      error instanceof BatchRecoveryError ? error.phase : WITHDRAW_PHASES.POOL,
  };
}

async function priorSpentMismatch(paths: BatchPoolPaths) {
  try {
    for (const row of (await readPool(paths)).entries) {
      if (!row.ready) continue;
      const child = await readBatchRecord(poolPaths(paths, row));
      if (
        child &&
        canonicalJson(child.terms) === canonicalJson(row.terms) &&
        priorBatchSpent(child) < BigInt(row.priorSpentAtomic ?? '0')
      )
        return true;
    }
  } catch {
    return false;
  }
  return false;
}

async function creditPoolRecovery(
  paths: BatchPoolPaths,
  row: PoolRow,
  target: string,
  retired: boolean,
  result: BatchRecoveryResult,
  store: Awaited<ReturnType<typeof openPoolStore>>,
) {
  const verifiedRecord = await recoveryBoundary(WITHDRAW_PHASES.POOL, () =>
    readBatchRecord(poolPaths(paths, row)),
  );
  if (
    !verifiedRecord ||
    canonicalJson(verifiedRecord.terms) !== canonicalJson(row.terms)
  )
    return recoveryFail(WITHDRAW_PHASES.POOL, SESSION_CODES.UNVERIFIED);
  const verified = retired
    ? retiredBatchGeneration(verifiedRecord, target)
    : verifiedRecord;
  if (
    result.notCreated
      ? !batchOpeningAbsent(verified)
      : verified.state !== SESSION_STATES.CLOSED ||
        verified.settlement?.transaction !== result.settlement!.transaction
  )
    return recoveryFail(WITHDRAW_PHASES.POOL, SESSION_CODES.UNVERIFIED);
  const priorSpent = priorBatchSpent(verifiedRecord);
  if (priorSpent > BigInt(row.priorSpentAtomic ?? '0'))
    return recoveryFail(WITHDRAW_PHASES.POOL, SESSION_CODES.UNVERIFIED);
  await recoveryBoundary(WITHDRAW_PHASES.POOL, () =>
    store.update((state) => {
      const next = state.entries.find(
        (entry) => entry.terms.sellerNodeId === row.terms.sellerNodeId,
      );
      if (!next) return sessionFail(SESSION_CODES.BINDING);
      if (result.settlement) {
        if (retired) {
          if (priorSpent === 0n) delete next.priorSpentAtomic;
          else next.priorSpentAtomic = String(priorSpent);
        } else next.refundedAtomic = result.settlement.refundedAtomic;
      }
      if (!retired) {
        next.requestId = null;
        next.uncertain = false;
      }
    }),
  );
}

async function childJournal(
  paths: BatchPoolPaths,
  row: PoolRow,
  mode: 'strict' | 'recovery',
) {
  if (mode === 'recovery') return poolChildRecovery(paths, row);
  return poolChild(paths, row);
}

async function recoverPoolEntries(
  options: Omit<BatchRecoveryOptions, 'paths'> & {
    paths: BatchPoolPaths;
    channelId?: string;
  },
  mode: 'strict' | 'recovery' = 'strict',
): Promise<BatchRecoveryResult[]> {
  const store = await recoveryBoundary(WITHDRAW_PHASES.POOL, () =>
    openPoolStore(options.paths, options.now ?? Date.now, mode),
  );
  const results: BatchRecoveryResult[] = [];
  try {
    const snapshot = await recoveryBoundary(WITHDRAW_PHASES.POOL, () =>
      store.read(),
    );
    for (const row of snapshot.entries) {
      let channelId = '';
      try {
        const child = await recoveryBoundary(WITHDRAW_PHASES.POOL, () => {
          options.signal?.throwIfAborted();
          return childJournal(options.paths, row, mode);
        });
        const targets = [
          child.channelId,
          ...(child.history ?? [])
            .filter((entry) => entry.retired)
            .map((entry) => entry.channelId),
        ];
        if (
          options.channelId !== undefined &&
          !targets.includes(options.channelId)
        )
          continue;
        for (const target of targets) {
          if (options.channelId !== undefined && target !== options.channelId)
            continue;
          channelId = target;
          try {
            const retired = target !== child.channelId;
            const result = await recoverBatchBuyer({
              ...options,
              paths: poolPaths(options.paths, row),
              ...(retired ? { generationChannelId: target } : {}),
            });
            if (!result)
              return recoveryFail(
                WITHDRAW_PHASES.POOL,
                SESSION_CODES.UNVERIFIED,
              );
            if (result.settlement || result.notCreated)
              await creditPoolRecovery(
                options.paths,
                row,
                target,
                retired,
                result,
                store,
              );
            results.push(result);
          } catch (error) {
            results.push(failureFor(error, target));
          }
        }
      } catch (error) {
        if (options.channelId !== undefined && channelId !== options.channelId)
          continue;
        results.push(failureFor(error, channelId));
      }
    }
    return results;
  } finally {
    await recoveryBoundary(WITHDRAW_PHASES.POOL, () => store.dispose());
  }
}
