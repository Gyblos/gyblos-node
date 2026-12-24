import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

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
import { poolUnresolved } from './support/pool-unresolved';
import { observedSettlement } from './support/settlement-observation';

type Chain = (
  channelId: string,
  depositAtomic: string,
) => Promise<SessionSettlement | undefined>;

async function legacyOpening(t: TestContext, chain: Chain) {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  await f.a.open();
  await f.a.buyer.dispose();
  const paths = batchPoolPathsIn({ GYBLOS_HOME: f.a.root });
  const buyer = createBuyerSessionPool({
    ...f.options,
    inspect: () => inspectBatchPool(paths),
    pool: () =>
      openBatchBuyerPool({
        paths,
        now: f.a.now,
        backend: async () => ({
          inspect: () => inspectBatchSession(f.a.buyerOptions.paths),
          create: (terms) => createBatchBuyer({ ...f.a.buyerOptions, terms }),
          observe: async (channelId) =>
            observedSettlement(
              f.a.buyerOptions.paths,
              await chain(channelId, f.a.terms.depositAtomic),
            ),
        }),
      }),
  });
  t.after(buyer.close);
  return { paths, buyer };
}

void test('the send gate clears a legacy channel the chain proves settled, even when its journal only shows an opening', async (t) => {
  let proofs = 0;
  const { paths, buyer } = await legacyOpening(
    t,
    async (channelId, deposit) => {
      proofs++;
      return {
        channelId,
        chargedAtomic: '0',
        refundedAtomic: deposit,
        transaction: 'synthetic-confirmed-close',
      };
    },
  );
  const [legacy] = await inspectBatchPool(paths);
  assert.equal(legacy?.legacy, true);
  assert.equal(legacy?.uncertain, true);
  assert.equal(await poolUnresolved(buyer), false);
  assert.equal(proofs > 0, true);
  const [cleared] = await inspectBatchPool(paths);
  assert.equal(cleared?.uncertain, false);
});

void test('a legacy channel the chain does not prove settled stays uncertain and blocks sends', async (t) => {
  const { paths, buyer } = await legacyOpening(t, async () => undefined);
  assert.equal(await poolUnresolved(buyer), true);
  const [row] = await inspectBatchPool(paths);
  assert.equal(row?.uncertain, true);
});

void test('a legacy channel whose chain lookup fails stays uncertain and blocks sends', async (t) => {
  const { paths, buyer } = await legacyOpening(t, async () => {
    throw new Error('synthetic chain lookup failure');
  });
  assert.equal(await poolUnresolved(buyer), true);
  const [row] = await inspectBatchPool(paths);
  assert.equal(row?.uncertain, true);
});
