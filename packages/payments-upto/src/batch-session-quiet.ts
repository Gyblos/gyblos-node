import { SELLER_IDLE_PLACE } from '@gyblos/config/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { closeBatch } from './batch-session-close';
import { topUpInDoubt } from './batch-session-top-up';
import type { BatchSellerContext } from './batch-session-types';

export async function closeQuietBatch(
  context: BatchSellerContext,
  starting: () => boolean,
) {
  const record = context.store.read();
  const now = context.options.now();
  if (
    record.state !== SESSION_STATES.OPEN ||
    now - record.lastActivity < SELLER_IDLE_PLACE.quietMs ||
    Object.values(record.requests).some((request) => !request.accepted) ||
    context.topUp ||
    topUpInDoubt(record, now) ||
    !starting()
  )
    return;
  await closeBatch(context);
}
