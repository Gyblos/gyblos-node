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
import {
  BatchClientError,
  type BatchDestination,
} from '@gyblos/transport-iroh/batch-client';

import { closeBatchChannel } from './batch-buyer-close';
import { stopAbandoned } from './batch-buyer-stop';
import type {
  BuyerBatchContext,
  BuyerBatchSessionOptions,
} from './batch-buyer-types';
import { BUYER_SELLER_PROOF_DIAGNOSTICS } from './constants';
import { bounded } from './operation';

export async function stoppedWindowRelease<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  proof: Pick<SellerProof, 'channelId' | 'requestId' | 'requestDigest'>,
  signal: AbortSignal,
) {
  if (!proof.requestDigest) return undefined;
  await stopAbandoned(context, proof, signal);
  return namedWindowRelease(context, proof, signal);
}

export async function namedWindowRelease<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  {
    channelId,
    requestId,
    requestDigest,
  }: Pick<SellerProof, 'channelId' | 'requestId' | 'requestDigest'>,
  signal: AbortSignal,
) {
  if (!requestDigest) return undefined;
  const result = await context
    .rpc(
      BATCH_METHODS.SNAPSHOT,
      { channelId, absentRequestId: requestId },
      signal,
    )
    .catch((error: unknown) => {
      if (
        error instanceof BatchClientError &&
        error.remote &&
        error.code === SESSION_CODES.UNVERIFIED
      )
        return undefined;
      throw error;
    });
  return !!result &&
    'snapshot' in result &&
    result.snapshot.channelId === channelId &&
    result.snapshot.state === SESSION_STATES.OPEN &&
    result.absentRequestId === requestId &&
    result.releasedDigest === requestDigest
    ? {
        snapshot: result.snapshot,
        absentRequestId: requestId,
        releasedDigest: requestDigest,
      }
    : undefined;
}

export function sellerProof<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  signal: AbortSignal,
) {
  return async (proof: SellerProof) => {
    const freed = () => stopAbandoned(context, proof, signal);
    const answered = await freed();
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
        const confirmed =
          'snapshot' in result &&
          result.snapshot.state === SESSION_STATES.OPEN &&
          result.snapshot.channelId === proof.channelId &&
          result.snapshot.cumulativeAtomic === proof.cumulativeAtomic;
        const reserved = confirmed && result.snapshot.reservedAtomic !== '0';
        return { confirmed, held: reserved && !answered && !(await freed()) };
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
  let held = false;
  let unproven: unknown;
  try {
    await options.buyer.releaseAbandoned?.(async (proof) => {
      if (proof.requestDigest) {
        const named = await stoppedWindowRelease(context, proof, current);
        const confirmed =
          named?.snapshot.cumulativeAtomic ===
          options.buyer.snapshot().cumulativeAtomic;
        refused ||= !confirmed;
        return confirmed ? named.snapshot : false;
      }
      const answer = await proven(proof);
      refused ||= !answer.confirmed;
      held = answer.held;
      return answer.confirmed && !held;
    });
  } catch (error) {
    unproven = error;
  }
  const settled = await options.buyer.reconcile((id) =>
    bounded(options.observe(id, current), current),
  );
  if (settled) return settled;
  if (held) return closeBatchChannel(context, current);
  if (unproven !== undefined) throw unproven;
  if (refused) return sessionFail(SESSION_CODES.UNVERIFIED);
  return settled;
}
