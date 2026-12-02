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

import { batchOpeningAbsent } from './batch-opening-proof';
import { openPoolStore, poolChild, poolPaths } from './batch-pool-store';
import {
  recoverBatchBuyer,
  type BatchRecoveryOptions,
  type BatchRecoveryResult,
} from './batch-recovery';
import type { BatchPaths } from './batch-session-types';
import { WITHDRAW_STEPS } from './constants';

export async function recoverBatchPool(
  options: Omit<BatchRecoveryOptions, 'paths'> & { paths: BatchPoolPaths },
): Promise<BatchRecoveryResult[]> {
  try {
    return await recoverPoolEntries(options);
  } catch (error) {
    if (
      !(error instanceof PaymentSessionError) ||
      (error.code !== SESSION_CODES.UNVERIFIED &&
        error.code !== SESSION_CODES.INVALID)
    )
      throw error;
  }
  const discovered = await recoverJournalHints(options);
  try {
    return await recoverPoolEntries(options);
  } catch {
    return discovered;
  }
}

async function journalHints(paths: BatchPoolPaths): Promise<BatchPaths[]> {
  const entries = await readdir(
    join(paths.directory, BATCH_POOL_FILES.channels),
    { withFileTypes: true },
  ).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return [];
    throw error;
  });
  const children = entries
    .filter((entry) => entry.isDirectory() && /^[a-f0-9]+$/.test(entry.name))
    .map((entry) => batchPoolChannelPaths(paths, entry.name));
  return [paths.legacy, ...children];
}

async function recoverJournalHints(
  options: Omit<BatchRecoveryOptions, 'paths'> & { paths: BatchPoolPaths },
): Promise<BatchRecoveryResult[]> {
  const results: BatchRecoveryResult[] = [];
  for (const hint of await journalHints(options.paths)) {
    try {
      options.signal?.throwIfAborted();
      const result = await recoverBatchBuyer({ ...options, paths: hint });
      if (result) results.push(result);
    } catch (error) {
      results.push(failureFor(error));
    }
  }
  return results;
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
