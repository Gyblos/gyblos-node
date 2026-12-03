// Holds buyer-wide authority while recovering existing child sessions; credit requires verified transfers.
import type { BatchPoolPaths } from '@gyblos/config/home-payments';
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
import { WITHDRAW_PHASES, WITHDRAW_STEPS } from './constants';
import { BatchRecoveryError, recoveryBoundary, recoveryFail } from './errors';

export async function recoverBatchPool(
  options: Omit<BatchRecoveryOptions, 'paths'> & {
    paths: BatchPoolPaths;
    channelId?: string;
  },
): Promise<BatchRecoveryResult[]> {
  const store = await recoveryBoundary(WITHDRAW_PHASES.POOL, () =>
    openPoolStore(options.paths, options.now ?? Date.now),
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
          return poolChild(options.paths, row);
        });
        channelId = child.channelId;
        if (options.channelId !== undefined && channelId !== options.channelId)
          continue;
        const result = await recoverBatchBuyer({
          ...options,
          paths: poolPaths(options.paths, row),
        });
        if (!result)
          return recoveryFail(WITHDRAW_PHASES.POOL, SESSION_CODES.UNVERIFIED);
        if (result.settlement || result.notCreated) {
          const verified = await recoveryBoundary(WITHDRAW_PHASES.POOL, () =>
            poolChild(options.paths, row),
          );
          if (
            result.notCreated
              ? !batchOpeningAbsent(verified)
              : verified.state !== SESSION_STATES.CLOSED ||
                verified.settlement?.transaction !==
                  result.settlement!.transaction
          )
            return recoveryFail(WITHDRAW_PHASES.POOL, SESSION_CODES.UNVERIFIED);
          await recoveryBoundary(WITHDRAW_PHASES.POOL, () =>
            store.update((state) => {
              const next = state.entries.find(
                (entry) => entry.terms.sellerNodeId === row.terms.sellerNodeId,
              );
              if (!next) return sessionFail(SESSION_CODES.BINDING);
              if (result.settlement)
                next.refundedAtomic = result.settlement.refundedAtomic;
              next.requestId = null;
              next.uncertain = false;
            }),
          );
        }
        results.push(result);
      } catch (error) {
        if (options.channelId !== undefined && channelId !== options.channelId)
          continue;
        results.push({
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
            error instanceof BatchRecoveryError
              ? error.phase
              : WITHDRAW_PHASES.POOL,
        });
      }
    }
    return results;
  } finally {
    await recoveryBoundary(WITHDRAW_PHASES.POOL, () => store.dispose());
  }
}
