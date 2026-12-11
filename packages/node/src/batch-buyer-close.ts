import { canonicalJson } from '@gyblos/protocol';
import { BATCH_METHODS, batchFail } from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import type { BuyerBatchContext } from './batch-buyer-types';
import { bounded } from './buyer-operation';

export async function closeBatchChannel<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  signal: AbortSignal,
  deadlineMs?: number,
) {
  const result = await context.rpc(
    BATCH_METHODS.CLOSE,
    { channelId: context.options.buyer.snapshot().channelId },
    signal,
    undefined,
    undefined,
    deadlineMs,
  );
  if (!('settlement' in result)) return batchFail();
  const observed = await context.options.buyer.reconcile((id) =>
    bounded(context.options.observe(id), signal),
  );
  if (!observed || canonicalJson(observed) !== canonicalJson(result.settlement))
    return batchFail(SESSION_CODES.UNVERIFIED);
  return observed;
}
