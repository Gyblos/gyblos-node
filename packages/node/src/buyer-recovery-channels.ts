import type { HomeEnvironment } from '@gyblos/config/home';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import {
  batchSessionSpent,
  entryDeposit,
  inspectBatchPool,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

export async function buyerRecoveryChannels(environment: HomeEnvironment) {
  const entries = await inspectBatchPool(batchPoolPathsIn(environment));
  return entries.flatMap((row) => {
    const stored = row.stored;
    if (!stored || stored.notCreated || stored.released || stored.empty)
      return [];
    return [
      {
        channelId: stored.snapshot.channelId,
        seller: row.terms.owner,
        sellerNodeId: row.terms.sellerNodeId,
        depositAtomic: entryDeposit(row),
        spentAtomic: batchSessionSpent(stored),
        ...(stored.settlementRefundAtomic !== undefined && {
          refundedAtomic: stored.settlementRefundAtomic,
        }),
        open:
          stored.snapshot.state === SESSION_STATES.OPEN ||
          stored.snapshot.state === SESSION_STATES.CLOSING,
        graceSeconds: row.terms.withdrawDelaySeconds,
      },
    ];
  });
}
