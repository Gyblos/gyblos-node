// Holds buyer-wide authority while recovering existing child sessions; credit requires verified transfers.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import {
  BATCH_POOL_FILES,
  batchPoolChannelPaths,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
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
import { openPoolStore, poolChild, poolPaths } from './batch-pool-store';
import {
  recoverBatchBuyer,
  type BatchRecoveryOptions,
  type BatchRecoveryResult,
} from './batch-recovery';
import { readBatchRecord } from './batch-session-state';
import type { BatchPaths } from './batch-session-types';
import { BATCH_POOL_DIAGNOSTICS, WITHDRAW_STEPS } from './constants';

export async function recoverBatchPool(
  options: Omit<BatchRecoveryOptions, 'paths'> & { paths: BatchPoolPaths },
): Promise<BatchRecoveryResult[]> {
  try {
    return await recoverPoolEntries(options);
  } catch (error) {
    if (!(await catalogRefusal(options.paths, error))) throw error;
  }
  const discovered = await recoverJournalHints(options);
  try {
    const results = await recoverPoolEntries(options);
    const known = new Set(results.map((result) => result.channelId));
    return [
      ...results,
      ...discovered.filter((result) => !known.has(result.channelId)),
    ];
  } catch (error) {
    reportCatalogRefusal(options, error);
    return [...discovered, failureFor(error)];
  }
}

async function catalogRefusal(
  paths: BatchPoolPaths,
  error: unknown,
): Promise<boolean> {
  if (error instanceof SyntaxError) return true;
  if (error instanceof PaymentSessionError)
    return (
      error.code === SESSION_CODES.UNVERIFIED ||
      error.code === SESSION_CODES.INVALID ||
      error.code === SESSION_CODES.UNAVAILABLE
    );
  if (!(error instanceof PrivateFileError)) return false;
  try {
    const lock = await acquireProcessLock(paths.lock);
    await lock.release();
    return true;
  } catch {
    return false;
  }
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
  options: Omit<BatchRecoveryOptions, 'paths'> & { paths: BatchPoolPaths },
): Promise<BatchRecoveryResult[]> {
  const { hints, failure } = await journalHints(options.paths);
  const results: BatchRecoveryResult[] = failure ? [failure] : [];
  for (const hint of hints) {
    try {
      options.signal?.throwIfAborted();
      const result = await recoverBatchBuyer({ ...options, paths: hint });
      if (result) results.push(result);
    } catch (error) {
      results.push(failureFor(error, await hintChannelId(hint)));
    }
  }
  return results;
}

async function hintChannelId(paths: BatchPaths): Promise<string> {
  try {
    return (await readBatchRecord(paths))?.channelId ?? '';
  } catch {
    return '';
  }
}

function reportCatalogRefusal(
  options: Omit<BatchRecoveryOptions, 'paths'>,
  error: unknown,
) {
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
        error instanceof PaymentSessionError
          ? error.code
          : BATCH_POOL_DIAGNOSTICS.code,
      cause: diagnosticCause(error),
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
  };
}

async function recoverPoolEntries(
  options: Omit<BatchRecoveryOptions, 'paths'> & { paths: BatchPoolPaths },
): Promise<BatchRecoveryResult[]> {
  const store = await openPoolStore(options.paths, options.now ?? Date.now);
  const results: BatchRecoveryResult[] = [];
  try {
    for (const row of store.read().entries) {
      let channelId = '';
      try {
        options.signal?.throwIfAborted();
        const child = await poolChild(options.paths, row);
        channelId = child.channelId;
        const result = await recoverBatchBuyer({
          ...options,
          paths: poolPaths(options.paths, row),
        });
        if (!result) return sessionFail(SESSION_CODES.UNVERIFIED);
        if (result.settlement || result.notCreated) {
          const verified = await poolChild(options.paths, row);
          if (
            result.notCreated
              ? !batchOpeningAbsent(verified)
              : verified.state !== SESSION_STATES.CLOSED ||
                verified.settlement?.transaction !==
                  result.settlement!.transaction
          )
            return sessionFail(SESSION_CODES.UNVERIFIED);
          await store.update((state) => {
            const next = state.entries.find(
              (entry) => entry.terms.sellerNodeId === row.terms.sellerNodeId,
            );
            if (!next) return sessionFail(SESSION_CODES.BINDING);
            if (result.settlement)
              next.refundedAtomic = result.settlement.refundedAtomic;
            next.requestId = null;
            next.uncertain = false;
          });
        }
        results.push(result);
      } catch (error) {
        results.push(failureFor(error, channelId));
      }
    }
    return results;
  } finally {
    await store.dispose();
  }
}
