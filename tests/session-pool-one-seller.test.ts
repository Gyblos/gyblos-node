import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';

import { multisellerLoopback } from './support/multiseller-session';

const WAIT_MS = 30_000;

async function usedChannelCut(t: TestContext) {
  const fixture = await multisellerLoopback();
  t.after(fixture.close);
  const [first, second] = fixture.offers;
  assert.ok(first && second);
  const seller = fixture.a.terms.sellerNodeId;
  const before = createBuyerSessionPool(fixture.options);
  await before.execute(await first.quote(1), first.input, t.signal);
  await before.close();
  const pool = await fixture.options.pool();
  await pool.begin(seller, (await first.quote(2)).offer.requestId);
  await pool.dispose();
  const buyer = createBuyerSessionPool(fixture.options);
  t.after(buyer.close);
  const row = async () =>
    (await inspectBatchPool(fixture.paths)).find(
      (entry) => entry.terms.sellerNodeId === seller,
    );
  const cut = await row();
  assert.equal(cut?.uncertain, true);
  assert.equal(cut.stored?.pending, false);
  assert.notEqual(cut.stored?.snapshot.cumulativeAtomic, '0');
  return { fixture, first, second, buyer, row };
}

void test('a buyer killed before a used channel recorded its question asks another seller at once', async (t) => {
  const { fixture, second, buyer } = await usedChannelCut(t);
  await buyer.execute(
    await second.quote(3),
    second.input,
    AbortSignal.timeout(WAIT_MS),
  );
  assert.equal(second.generations(), 1);
  assert.deepEqual(fixture.a.calls, ['deposit']);
});

void test('a question that never reached its used channel is proven unsent, and the seller answers again on that channel', async (t) => {
  const { fixture, first, buyer, row } = await usedChannelCut(t);
  await buyer.execute(
    await first.quote(3),
    first.input,
    AbortSignal.timeout(WAIT_MS),
  );
  assert.equal(first.generations(), 2);
  assert.equal((await row())?.uncertain, false);
  assert.deepEqual(fixture.a.calls, ['deposit']);
});
