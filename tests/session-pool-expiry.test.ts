import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

async function expiredPool(t: { after(run: () => Promise<void>): void }) {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: {
      ...f.options.policy,
      renewalBudgetAtomic: '30000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    },
  });
  t.after(buyer.close);
  const signal = new AbortController().signal;
  await buyer.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  const [row] = await inspectBatchPool(f.paths);
  assert.ok(row?.stored);
  return { f, buyer, signal, row };
}

void test('an expired channel the seller closed is recorded and its refund credited without a request', async (t) => {
  const { f, buyer, signal, row } = await expiredPool(t);
  f.a.time(row.terms.expiresAt + 1);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  const [after] = await inspectBatchPool(f.paths);
  assert.equal(after?.stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(
    after?.refundedAtomic,
    String(
      BigInt(row.terms.depositAtomic) -
        BigInt(row.stored.snapshot.cumulativeAtomic),
    ),
  );
  assert.equal(after?.requestId, null);
  assert.equal(after?.uncertain, false);
});

void test('an expired channel the seller has not closed yet stays open and unblocked', async (t) => {
  const { f, buyer, signal, row } = await expiredPool(t);
  f.a.time(row.terms.expiresAt + 1);
  await buyer.returnExpired(signal);
  const [after] = await inspectBatchPool(f.paths);
  assert.equal(after?.stored?.snapshot.state, SESSION_STATES.OPEN);
  assert.equal(after?.refundedAtomic, '0');
  assert.equal(after?.uncertain, false);
  assert.equal(await buyer.unresolved(), false);
});

void test('an unexpired channel is never touched by the expiry check', async (t) => {
  const { f, buyer, signal } = await expiredPool(t);
  const observed = f.observations.get(f.a.terms.sellerNodeId) ?? 0;
  await buyer.returnExpired(signal);
  assert.equal(f.observations.get(f.a.terms.sellerNodeId) ?? 0, observed);
  const [after] = await inspectBatchPool(f.paths);
  assert.equal(after?.stored?.snapshot.state, SESSION_STATES.OPEN);
});
