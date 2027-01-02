import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type SellerProof,
  type SessionRequest,
  type SessionSnapshot,
} from '@gyblos/protocol/payment-session';
import type {
  SessionBlockBuyer,
  SessionDeclineProof,
} from '@gyblos/protocol/session-blocks';
import { createDiagnostics } from '@gyblos/runtime/diagnostics';
import {
  BatchClientError,
  type BatchDestination,
} from '@gyblos/transport-iroh/batch-client';

import { isBlockBuyer } from './batch-block-ports';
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

async function namedWindowRelease<Remote extends BatchDestination>(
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
    result.snapshot.expiresAt === context.terms.expiresAt &&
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

interface Waiting {
  proof: SessionDeclineProof;
  signal: AbortSignal;
  publish: (write: Promise<void>) => void;
}
const waiting = new WeakMap<SessionBlockBuyer, Set<Waiting>>();

async function combine(
  buyer: SessionBlockBuyer,
  proof: SessionDeclineProof,
  signal: AbortSignal,
) {
  const pending = waiting.get(buyer) ?? new Set<Waiting>();
  waiting.set(buyer, pending);
  const { snapshot } = proof;
  const others = Array.from(pending).filter(
    ({ proof: other, signal: limit }) =>
      !limit.aborted &&
      other.snapshot.channelId === snapshot.channelId &&
      other.snapshot.cumulativeAtomic === snapshot.cumulativeAtomic &&
      other.snapshot.reservedAtomic === snapshot.reservedAtomic,
  );
  const proofs = [proof, ...others.map((row) => row.proof)];
  const total = proofs.reduce(
    (sum, row) => sum + BigInt(row.request.maxAtomic),
    0n,
  );
  if (
    buyer.releaseDeclinedTogether &&
    others.length &&
    total + BigInt(snapshot.reservedAtomic) ===
      BigInt(buyer.snapshot().reservedAtomic)
  ) {
    const write = buyer.releaseDeclinedTogether(proofs);
    for (const row of others) {
      pending.delete(row);
      row.publish(write);
    }
    await write;
    return true;
  }
  const ready = new AbortController();
  let publication: Promise<void> | undefined;
  const row: Waiting = {
    signal,
    proof,
    publish(write) {
      publication = write;
      ready.abort();
    },
  };
  pending.add(row);
  try {
    await delay(BATCH_SESSION_DEFAULTS.busyResendMs, undefined, {
      signal: AbortSignal.any([signal, ready.signal]),
    });
    return false;
  } catch (error) {
    if (!publication) throw error;
    await publication;
    return true;
  } finally {
    pending.delete(row);
  }
}

function stale(error: unknown) {
  return (
    error instanceof PaymentSessionError &&
    (error.code === SESSION_CODES.UNVERIFIED ||
      error.code === SESSION_CODES.BUSY)
  );
}

export async function releaseWindowDecline<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  request: SessionRequest,
  initial: SessionSnapshot,
  signal: AbortSignal,
) {
  const { buyer } = context.options;
  if (!isBlockBuyer(buyer) || !buyer.releaseDeclined)
    return sessionFail(SESSION_CODES.UNVERIFIED);
  const { channelId } = initial;
  if (initial.cumulativeAtomic === buyer.snapshot().cumulativeAtomic) {
    try {
      return await buyer.releaseDeclined(channelId, request, true, initial);
    } catch (error) {
      if (!stale(error)) throw error;
    }
  }
  const limit = AbortSignal.any([
    signal,
    context.lifetime.signal,
    AbortSignal.timeout(BATCH_SESSION_DEFAULTS.cutQuestionProofMs),
  ]);
  for (let i = 0; i < BATCH_SESSION_DEFAULTS.sellerProofAttempts; i++) {
    limit.throwIfAborted();
    const answer = await namedWindowRelease(
      context,
      { channelId, ...request },
      limit,
    );
    limit.throwIfAborted();
    if (!answer || answer.snapshot.expiresAt !== initial.expiresAt)
      return sessionFail(SESSION_CODES.UNVERIFIED);
    const { snapshot } = answer;
    const current = buyer.snapshot();
    try {
      if (snapshot.cumulativeAtomic === current.cumulativeAtomic) {
        if (
          BigInt(snapshot.reservedAtomic) + BigInt(request.maxAtomic) <
          BigInt(current.reservedAtomic)
        ) {
          if (await combine(buyer, { request, ...answer }, limit)) return;
          continue;
        }
        return await buyer.releaseDeclined(channelId, request, true, snapshot);
      }
    } catch (error) {
      if (!stale(error)) throw error;
    }
    if (i + 1 < BATCH_SESSION_DEFAULTS.sellerProofAttempts)
      await delay(BATCH_SESSION_DEFAULTS.busyResendMs, undefined, {
        signal: limit,
      });
  }
  return sessionFail(SESSION_CODES.UNVERIFIED);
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
