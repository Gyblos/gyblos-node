import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { untilFinal } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_METHODS,
  BatchChannelError,
  batchFail,
} from '@gyblos/protocol/batch-channel';
import {
  SESSION_CODES,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import { approveBeforeClose } from './batch-approval';
import type { BuyerBatchContext } from './batch-buyer-types';
import { sellerUnreached } from './buyer-paid-error';
import { bounded } from './operation';

function finalSettlement<Remote extends BatchDestination>(
  { options: { buyer, observe } }: BuyerBatchContext<Remote>,
  signal: AbortSignal,
  windowMs?: number,
): Promise<SessionSettlement | undefined> {
  return untilFinal(
    (window) => {
      let proved = false;
      return buyer
        .reconcile(async (id) => {
          const proof = await bounded(observe(id, window), window);
          proved = proof !== undefined;
          return proof;
        })
        .catch((error: unknown) => {
          if (proved) throw error;
          return undefined;
        });
    },
    signal,
    windowMs,
  );
}

async function awaitBatchClose<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  signal: AbortSignal,
) {
  await context.options.buyer.closing?.();
  return finalSettlement(
    context,
    signal,
    BATCH_SESSION_DEFAULTS.closedConfirmMs,
  );
}

export async function finishBatchClose<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  signal: AbortSignal,
) {
  const settled = await context.options.buyer
    .reconcile((id) => bounded(context.options.observe(id, signal), signal))
    .catch(() => undefined);
  if (settled) return settled;
  signal.throwIfAborted();
  try {
    await approveBeforeClose(context, signal);
    await requestClose(context, signal);
    await context.options.buyer.closing?.();
  } catch (error) {
    if (sellerUnreached(error)) throw error;
  }
  return finalSettlement(
    context,
    signal,
    BATCH_SESSION_DEFAULTS.closedConfirmMs,
  );
}

async function requestClose<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  signal: AbortSignal,
  deadlineMs?: number,
): Promise<SessionSettlement | undefined> {
  try {
    const result = await context.rpc(
      BATCH_METHODS.CLOSE,
      { channelId: context.options.buyer.snapshot().channelId },
      signal,
      undefined,
      undefined,
      deadlineMs,
    );
    return 'settlement' in result ? result.settlement : batchFail();
  } catch (error) {
    if (
      error instanceof BatchChannelError &&
      error.remote &&
      error.code === SESSION_CODES.UNVERIFIED
    )
      return undefined;
    throw error;
  }
}

export async function closeBatchChannel<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  signal: AbortSignal,
  deadlineMs?: number,
) {
  await context.options.buyer.topUp?.halt();
  const reported = await requestClose(context, signal, deadlineMs);
  await context.options.buyer.closing?.();
  const settled = await finalSettlement(context, signal);
  if (
    !settled ||
    (reported &&
      settled.refundedAtomic !== null &&
      (settled.chargedAtomic !== reported.chargedAtomic ||
        settled.refundedAtomic !== reported.refundedAtomic))
  )
    return batchFail(SESSION_CODES.UNVERIFIED);
  return settled;
}

async function settleBatchChannel<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  signal: AbortSignal,
  deadlineMs?: number,
) {
  await approveBeforeClose(context, signal);
  return closeBatchChannel(context, signal, deadlineMs);
}

export function closeOperations<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  exclusive: <T>(
    context: BuyerBatchContext<Remote>,
    operation: (signal: AbortSignal) => Promise<T>,
    external?: AbortSignal,
    network?: boolean,
  ) => Promise<T>,
) {
  return {
    close: (signal?: AbortSignal, deadlineMs?: number) =>
      exclusive(
        context,
        (current) => settleBatchChannel(context, current, deadlineMs),
        signal,
      ),
    awaitClose: (signal?: AbortSignal) =>
      exclusive(
        context,
        (current) => awaitBatchClose(context, current),
        signal,
        false,
      ),
    finishClose: (signal?: AbortSignal) =>
      exclusive(
        context,
        (current) => finishBatchClose(context, current),
        signal,
      ),
  };
}
