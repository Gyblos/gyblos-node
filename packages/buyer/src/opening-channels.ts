import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

export async function openingChannels(doubtful: () => Promise<string[]>) {
  const doubts = new Set(await doubtful());
  const entries = await inspectBatchPool(batchPoolPathsIn(process.env), {
    includeLegacy: false,
  });
  return entries.flatMap(({ stored, terms }) =>
    stored &&
    stored.snapshot.cumulativeAtomic === '0' &&
    (stored.openingPending ||
      (stored.snapshot.state === SESSION_STATES.OPEN &&
        !doubts.has(terms.sellerNodeId))) &&
    !stored.notCreated &&
    !stored.openingReturned &&
    Date.now() < terms.expiresAt
      ? [terms.sellerNodeId]
      : [],
  );
}
