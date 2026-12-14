import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  createBatchBuyer,
  type BatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';

import { multisellerLoopback } from './multiseller-session';

export async function adoptedPool(
  t: { after(run: () => Promise<void>): void },
  withdrawn: boolean[],
  whenExhausted: (typeof CHANNEL_WHEN_EXHAUSTED)[keyof typeof CHANNEL_WHEN_EXHAUSTED] = CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  wrapPool?: (pool: BatchBuyerPool) => BatchBuyerPool,
) {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const legacy = await createBatchBuyer({
    ...f.a.buyerOptions,
    paths: f.paths.legacy,
  });
  const seller = f.a.seller();
  await seller.open(await legacy.open());
  await legacy.openingRecovery?.claim();
  const request = f.a.request(1);
  await legacy.begin(request);
  await seller.reserve(request, f.a.terms.buyerNodeId);
  const bill = await seller.finish(request.requestId, '40');
  await seller.accept(
    bill,
    await legacy.approve(bill, '40'),
    f.a.terms.buyerNodeId,
  );
  await legacy.acknowledge(request.requestId);
  await legacy.dispose();
  const buyer = createBuyerSessionPool({
    ...f.options,
    ...(wrapPool && { pool: async () => wrapPool(await f.options.pool()) }),
    policy: {
      ...f.options.policy,
      renewalBudgetAtomic: '30000',
      whenExhausted,
    },
    withdrawExpired: async (entry) => {
      withdrawn.push(entry.legacy);
      return undefined;
    },
  });
  t.after(buyer.close);
  return { f, buyer, request, signal: new AbortController().signal };
}
