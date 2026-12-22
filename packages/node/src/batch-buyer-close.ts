import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { canonicalJson } from '@gyblos/protocol';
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

import type { BuyerBatchContext } from './batch-buyer-types';
import { bounded } from './operation';

async function finalSettlement<Remote extends BatchDestination>(
  { options: { buyer, observe } }: BuyerBatchContext<Remote>,
  signal: AbortSignal,
): Promise<SessionSettlement | undefined> {
  const window = AbortSignal.any([
    signal,
    AbortSignal.timeout(BATCH_SESSION_DEFAULTS.maxOpeningConfirmMs),
  ]);
  let waitMs: number = BATCH_SESSION_DEFAULTS.openingConfirmFirstPollMs;
  while (!window.aborted) {
    let proved = false;
    const settled = await buyer
      .reconcile(async (id) => {
        const proof = await bounded(observe(id, window), window);
        proved = proof !== undefined;
        return proof;
      })
      .catch((error: unknown) => {
        if (proved) throw error;
        return undefined;
      });
    if (settled) return settled;
    await delay(waitMs, undefined, { signal: window }).catch(() => undefined);
    waitMs = Math.min(waitMs * 2, BATCH_SESSION_DEFAULTS.openingConfirmPollMs);
  }
  signal.throwIfAborted();
  return undefined;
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
  const reported = await requestClose(context, signal, deadlineMs);
  const settled = await finalSettlement(context, signal);
  if (
    !settled ||
    (reported && canonicalJson(settled) !== canonicalJson(reported))
  )
    return batchFail(SESSION_CODES.UNVERIFIED);
  return settled;
}
