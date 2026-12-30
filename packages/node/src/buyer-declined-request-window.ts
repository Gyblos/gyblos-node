import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  PaymentSessionError,
  SESSION_CODES,
  sessionFail,
  type SessionRequest,
  type SessionSnapshot,
} from '@gyblos/protocol/payment-session';
import type {
  SessionBlockBuyer,
  SessionDeclineProof,
} from '@gyblos/protocol/session-blocks';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import { isBlockBuyer } from './batch-block-ports';
import type { BuyerBatchContext } from './batch-buyer-types';
import { namedWindowRelease } from './batch-seller-proof';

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
