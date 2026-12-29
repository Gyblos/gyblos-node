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
} from './batch-pool-store';
import type { PoolRow } from './batch-pool-types';
import {
  recoverBatchBuyer,
  type BatchRecoveryOptions,
  type BatchRecoveryResult,
} from './batch-recovery';
import { priorBatchSpent } from './batch-session-archive';
import {
  batchGenerationChannelIds,
  retiredBatchGeneration,
} from './batch-session-history';
import { readBatchRecord } from './batch-session-state';
import type { BatchPaths } from './batch-session-types';
import {
  BATCH_POOL_DIAGNOSTICS,
  WITHDRAW_PHASES,
  WITHDRAW_STEPS,
} from './constants';
import {
  BatchRecoveryError,
  BatchRecoveryUncheckedError,
  recoveryBoundary,
  recoveryFail,
} from './errors';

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
    const results = await recoverPoolEntries(options, poolChildRecovery);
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
      const lock = await acquireProcessLock(paths.lock, {
        allowTakeover: false,
      });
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
    try {
      options.signal?.throwIfAborted();
      const ids = await hintChannelIds(hint);
      for (const id of ids) {
        if (options.channelId !== undefined && id !== options.channelId)
          continue;
        try {
          const result = await recoverBatchBuyer({
            ...options,
            byOwner: true,
            paths: hint,
            ...(id !== ids[0] ? { generationChannelId: id } : {}),
          });
          if (result && !unnamedMissingChannel(options, id !== ids[0], result))
            results.push(result);
        } catch (error) {
          if (unnamedUnchecked(options, error)) continue;
          results.push(failureFor(error, id));
        }
      }
    } catch (error) {
      results.push(failureFor(error));
    }
  }
  return results;
}

async function hintChannelIds(paths: BatchPaths): Promise<string[]> {
  try {
    const record = await readBatchRecord(paths);
    if (!record) return [];
    return batchGenerationChannelIds(record);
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

function unnamedMissingChannel(
  options: { channelId?: string },
  archived: boolean,
  result: BatchRecoveryResult,
) {
  return (
    archived && result.notCreated === true && options.channelId === undefined
  );
}
function unnamedUnchecked(options: { channelId?: string }, error: unknown) {
  return (
    options.channelId === undefined &&
    error instanceof BatchRecoveryUncheckedError
  );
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

async function creditPoolRecovery(
  paths: BatchPoolPaths,
  row: PoolRow,
  target: string,
  retired: boolean,
  result: BatchRecoveryResult,
  store: Awaited<ReturnType<typeof openPoolStore>>,
) {
  const verifiedRecord = await recoveryBoundary(WITHDRAW_PHASES.POOL, () =>
    poolChildRecovery(paths, row),
  );
  const verified = retired
    ? retiredBatchGeneration(verifiedRecord, target)
    : verifiedRecord;
  if (
    result.notCreated
      ? !batchOpeningAbsent(verified)
      : verified.state !== SESSION_STATES.CLOSED ||
        canonicalJson(verified.settlement) !== canonicalJson(result.settlement)
  )
    return recoveryFail(WITHDRAW_PHASES.POOL, SESSION_CODES.UNVERIFIED);
  if (retired && !store.published) return;
  await recoveryBoundary(WITHDRAW_PHASES.POOL, () =>
    store.update((state) => {
      const next = state.entries.find(
        (entry) => entry.terms.sellerNodeId === row.terms.sellerNodeId,
      );
      if (!next) return sessionFail(SESSION_CODES.BINDING);
      if (result.settlement) {
        if (retired) {
          const proven =
            BigInt(verified.cumulativeAtomic) -
            BigInt(result.settlement.chargedAtomic);
          const priorSpent = priorBatchSpent(verifiedRecord);
          const credited = BigInt(next.priorSpentAtomic ?? '0') - proven;
          const bounded = credited > priorSpent ? credited : priorSpent;
          if (bounded === 0n) delete next.priorSpentAtomic;
          else next.priorSpentAtomic = String(bounded);
        } else next.refundedAtomic = result.settlement.refundedAtomic ?? '0';
      }
      if (!retired) {
        next.requestId = null;
        next.uncertain = false;
      }
    }),
  );
}

async function recoverPoolEntries(
  options: Omit<BatchRecoveryOptions, 'paths'> & {
    paths: BatchPoolPaths;
    channelId?: string;
  },
  childCheck: typeof poolChild = poolChild,
): Promise<BatchRecoveryResult[]> {
  const store = await recoveryBoundary(WITHDRAW_PHASES.POOL, () =>
    openPoolStore(options.paths, options.now ?? Date.now, childCheck),
  );
  const results: BatchRecoveryResult[] = [];
  try {
    const snapshot = await recoveryBoundary(WITHDRAW_PHASES.POOL, () =>
      store.read(),
    );
    for (const row of snapshot.entries) {
      try {
        const child = await recoveryBoundary(WITHDRAW_PHASES.POOL, () => {
          options.signal?.throwIfAborted();
          return childCheck(options.paths, row);
        });
        for (const target of batchGenerationChannelIds(child)) {
          if (options.channelId !== undefined && target !== options.channelId)
            continue;
          try {
            const retired = target !== child.channelId;
            const result = await recoverBatchBuyer({
              ...options,
              byOwner: true,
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
            if (!unnamedMissingChannel(options, retired, result))
              results.push(result);
          } catch (error) {
            if (unnamedUnchecked(options, error)) continue;
            results.push(failureFor(error, target));
          }
        }
      } catch (error) {
        if (options.channelId !== undefined) continue;
        results.push(failureFor(error));
      }
    }
    return results;
  } finally {
    await recoveryBoundary(WITHDRAW_PHASES.POOL, () => store.dispose());
  }
}
