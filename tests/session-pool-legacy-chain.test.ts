import assert from 'node:assert/strict';
import { test } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  createBatchBuyer,
  inspectBatchPool,
  inspectBatchSession,
  openBatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';
import type { SessionSettlement } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

void test('the send gate clears a legacy channel the chain proves settled, even when its journal only shows an opening', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  await f.a.open();
  await f.a.buyer.dispose();
  const paths = batchPoolPathsIn({ GYBLOS_HOME: f.a.root });
  let proofs = 0;
  const chainProof = (channelId: string): SessionSettlement => {
    proofs++;
    return {
      channelId,
      chargedAtomic: '0',
      refundedAtomic: f.a.terms.depositAtomic,
      transaction: 'synthetic-confirmed-close',
    };
  };
  const buyer = createBuyerSessionPool({
    ...f.options,
    inspect: () => inspectBatchPool(paths),
    pool: () =>
      openBatchBuyerPool({
        paths,
        now: f.a.now,
        backend: async () => ({
          inspect: () => inspectBatchSession(f.a.buyerOptions.paths),
          create: (terms) =>
            createBatchBuyer({ ...f.a.buyerOptions, terms }),
          observe: async (channelId) => chainProof(channelId),
        }),
      }),
  });
  t.after(buyer.close);
  const [legacy] = await inspectBatchPool(paths);
  assert.equal(legacy?.legacy, true);
  assert.equal(legacy?.uncertain, true);
  assert.equal(await buyer.unresolved(), false);
  assert.equal(proofs > 0, true);
  const [cleared] = await inspectBatchPool(paths);
  assert.equal(cleared?.uncertain, false);
});
