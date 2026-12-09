// A pool without a configured total is bounded by what the wallet can fund; all keys and records are synthetic.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { openBatchBuyerPool } from '@gyblos/payments-upto/batch-session';
import { UnsentChannelLimitError } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

async function uncappedPool(
  t: { after(run: () => Promise<void>): void },
  fund: (sellerNodeId: string, inFlightAtomic: string) => Promise<void>,
) {
  const rig = await sessionRig();
  t.after(rig.dispose);
  const pool = await openBatchBuyerPool({
    paths: batchPoolPathsIn({ GYBLOS_HOME: join(rig.root, 'pool') }),
    now: rig.now,
    fund: async (terms, inFlightAtomic) =>
      fund(terms.sellerNodeId, inFlightAtomic),
    backend: async () => assert.fail('no financial construction'),
  });
  t.after(() => pool.dispose());
  return { rig, pool };
}

void test('a pool without a configured total opens one channel per seller and reports no cap', async (t) => {
  const funded: [string, string][] = [];
  const { rig, pool } = await uncappedPool(t, async (seller, inFlight) => {
    funded.push([seller, inFlight]);
  });
  const b = '56'.repeat(32);
  await pool.allocate(rig.terms);
  await pool.allocate({ ...rig.terms, sellerNodeId: b });
  await pool.allocate(rig.terms);
  assert.deepEqual(funded, [
    [rig.terms.sellerNodeId, '0'],
    [b, rig.terms.depositAtomic],
  ]);
  assert.deepEqual(await pool.budget(), {
    committedAtomic: String(2n * BigInt(rig.terms.depositAtomic)),
    availableAtomic: null,
  });
});

void test('a deposit the wallet cannot fund is refused inside the pool before any row is written', async (t) => {
  const { rig, pool } = await uncappedPool(t, async (seller, inFlight) => {
    if (inFlight !== '0') throw new UnsentChannelLimitError(seller);
  });
  await pool.allocate(rig.terms);
  const b = '56'.repeat(32);
  const [second, third] = await Promise.allSettled([
    pool.allocate({ ...rig.terms, sellerNodeId: b }),
    pool.allocate({ ...rig.terms, sellerNodeId: '78'.repeat(32) }),
  ]);
  assert.equal(second.status, 'rejected');
  assert.equal(third.status, 'rejected');
  assert.deepEqual(
    (await pool.list()).map((row) => row.terms.sellerNodeId),
    [rig.terms.sellerNodeId],
  );
});
