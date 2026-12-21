import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  createBatchBuyer,
  inspectBatchPool,
} from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

async function channel(t: test.TestContext) {
  const f = await multisellerLoopback(null, '100');
  t.after(f.close);
  const pool = await f.options.pool();
  const { terms } = f.a;
  await pool.allocate(terms);
  await pool.dispose();
  const paths = batchPoolChannelPaths(f.paths, terms.sellerNodeId);
  const buyer = await createBatchBuyer({
    ...f.a.buyerOptions,
    paths,
    openingStatus: async () => OPENING_STATUS.PRESENT,
  });
  t.after(buyer.dispose);
  await f.a.seller().open(await buyer.open());
  const record = async (patch: object) => {
    await buyer.dispose();
    const current: unknown = JSON.parse(await readFile(paths.state, 'utf8'));
    assert.ok(typeof current === 'object' && current);
    await writeFile(paths.state, JSON.stringify({ ...current, ...patch }), {
      mode: 0o600,
    });
  };
  return { f, buyer, record };
}

void test('a requested close that still has an opening marker resumes after restart', async (t) => {
  const { f, buyer, record } = await channel(t);
  assert.equal(await buyer.openingRecovery?.claim(), true);
  await record({ state: SESSION_STATES.CLOSING });
  const [before] = await inspectBatchPool(f.paths);
  assert.equal(before?.stored?.openingPending, true);
  const calls: string[] = [];
  const restarted = createBuyerSessionPool({
    ...f.options,
    probeOpening: async () => {
      calls.push('probe');
      return false;
    },
    withdrawExpired: async () => {
      calls.push('recover');
      return undefined;
    },
  });
  t.after(restarted.close);
  await restarted.returnExpired(t.signal);
  assert.deepEqual(calls, ['recover']);
});

for (const refund of ['20', '0']) {
  void test(`an interrupted pool credit for a fully authorized deposit records ${refund} exactly once after restart`, async (t) => {
    const { f, buyer, record } = await channel(t);
    const req = f.a.request(1, '100');
    const seller = f.a.seller();
    const peer = f.a.terms.buyerNodeId;
    await buyer.begin(req);
    await seller.reserve(req, peer);
    const bill = await seller.finish(req.requestId, '100');
    const voucher = await buyer.approve(bill, '100');
    await seller.accept(bill, voucher, peer);
    await buyer.acknowledge(req.requestId);
    const { channelId, cumulativeAtomic } = buyer.snapshot();
    assert.equal(cumulativeAtomic, '100');
    await record({
      state: SESSION_STATES.CLOSED,
      settlement: {
        channelId,
        transaction: 'synthetic',
        chargedAtomic: String(100 - Number(refund)),
        refundedAtomic: refund,
      },
    });
    const [before] = await inspectBatchPool(f.paths);
    assert.equal(before?.stored?.settled, true);
    assert.equal(before.refundedAtomic, '0');
    const pool = await f.options.pool();
    t.after(pool.dispose);
    const resolve = t.mock.method(pool, 'resolve');
    const restarted = createBuyerSessionPool({
      ...f.options,
      pool: async () => pool,
    });
    t.after(restarted.close);
    await restarted.returnExpired(t.signal);
    await restarted.returnExpired(t.signal);
    const [after] = await inspectBatchPool(f.paths);
    assert.equal(after?.refundedAtomic, refund);
    assert.equal(resolve.mock.callCount(), refund === '0' ? 0 : 1);
    assert.equal((await pool.budget()).committedAtomic, '0');
  });
}
