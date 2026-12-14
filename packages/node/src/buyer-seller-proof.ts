import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import type { BuyerBatchContext } from './batch-buyer-types';

export function sellerProof<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  signal: AbortSignal,
) {
  return async (proof: { channelId: string; cumulativeAtomic: string }) => {
    for (
      let attempt = 0;
      attempt < BATCH_SESSION_DEFAULTS.sellerProofAttempts;
      attempt++
    ) {
      try {
        const result = await context.rpc(
          BATCH_METHODS.SNAPSHOT,
          { channelId: proof.channelId },
          AbortSignal.any([
            signal,
            AbortSignal.timeout(BATCH_SESSION_DEFAULTS.sellerProofAttemptMs),
          ]),
        );
        return (
          'snapshot' in result &&
          result.snapshot.state === SESSION_STATES.OPEN &&
          result.snapshot.channelId === proof.channelId &&
          result.snapshot.cumulativeAtomic === proof.cumulativeAtomic
        );
      } catch {
        signal.throwIfAborted();
        if (attempt + 1 < BATCH_SESSION_DEFAULTS.sellerProofAttempts)
          await delay(BATCH_SESSION_DEFAULTS.sellerProofRetryMs, undefined, {
            signal,
          });
      }
    }
    return sessionFail(SESSION_CODES.STATUS_UNKNOWN);
  };
}
