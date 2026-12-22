import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type SellerProof,
} from '@gyblos/protocol/payment-session';
import { createDiagnostics } from '@gyblos/runtime/diagnostics';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import { stopAbandoned } from './batch-buyer-stop';
import type {
  BuyerBatchContext,
  BuyerBatchSessionOptions,
} from './batch-buyer-types';
import { BUYER_SELLER_PROOF_DIAGNOSTICS } from './constants';
import { bounded } from './operation';

export function sellerProof<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  signal: AbortSignal,
) {
  return async (proof: SellerProof) => {
    await stopAbandoned(context, proof, signal);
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
    const { component, operation, phase, code } =
      BUYER_SELLER_PROOF_DIAGNOSTICS;
    createDiagnostics({
      component,
      operation,
      phases: [phase],
      codes: [code],
      sink: context.options.diagnostics,
    })
      .start()
      .report({ phase, code });
    return sessionFail(SESSION_CODES.STATUS_UNKNOWN);
  };
}

export async function reconcileUnanswered<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  options: BuyerBatchSessionOptions<Remote>,
  current: AbortSignal,
) {
  const proven = sellerProof(context, current);
  let refused = false;
  let unproven: unknown;
  try {
    await options.buyer.releaseAbandoned?.(async (proof) => {
      const confirmed = await proven(proof);
      refused ||= !confirmed;
      return confirmed;
    });
  } catch (error) {
    unproven = error;
  }
  const settled = await options.buyer.reconcile((id) =>
    bounded(options.observe(id, current), current),
  );
  if (settled) return settled;
  if (unproven !== undefined) throw unproven;
  if (refused) return sessionFail(SESSION_CODES.UNVERIFIED);
  return settled;
}
