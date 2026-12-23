import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import {
  batchConversation,
  CONVERSATION_INPUT,
} from './support/batch-conversation';

const FINAL_AFTER_MS = 700;

async function answered(t: TestContext) {
  const f = await batchConversation();
  t.after(f.close);
  const { observe } = f.rig.sellerOptions;
  const buyerReads = { failing: 0, total: 0 };
  f.rig.sellerOptions.observe = async (id) => {
    buyerReads.total++;
    if (buyerReads.failing-- > 0) throw new Error('synthetic RPC outage');
    return observe(id);
  };
  const result = await f
    .buyer()
    .execute(await f.quote(1), CONVERSATION_INPUT, AbortSignal.timeout(10_000));
  const charged = result.approval.approvedAtomic;
  const refunded = String(BigInt(f.rig.terms.depositAtomic) - BigInt(charged));
  f.rig.confirmed(false);
  const close = (ms = 10_000) => {
    const closing = f.buyer().settle(AbortSignal.timeout(ms));
    closing.catch(() => undefined);
    return closing;
  };
  const sellerSettled = async () => {
    for (let waited = 0; waited < 3_000; waited += 10) {
      if (f.rig.calls.includes('refund')) return;
      await delay(10);
    }
    assert.fail('the seller never settled');
  };
  const state = async () => (await f.inspect())?.snapshot.state;
  return { f, charged, refunded, close, sellerSettled, state, buyerReads };
}

void test('a close waits until the settlement its seller sent is final on chain', async (t) => {
  const { f, charged, refunded, close, sellerSettled, state } =
    await answered(t);
  const closing = close();
  await sellerSettled();
  await delay(FINAL_AFTER_MS);
  assert.equal(await state(), SESSION_STATES.CLOSING);
  f.rig.confirmed(true);
  const settled = await closing;
  assert.equal(settled?.chargedAtomic, charged);
  assert.equal(settled?.refundedAtomic, refunded);
  assert.equal(await state(), SESSION_STATES.CLOSED);
});

void test('a close keeps looking when a chain read fails before the settlement is final', async (t) => {
  const { f, refunded, close, sellerSettled, buyerReads } = await answered(t);
  const closing = close();
  await sellerSettled();
  buyerReads.failing = 2;
  f.rig.confirmed(true);
  assert.equal((await closing)?.refundedAtomic, refunded);
});

void test('a close that never becomes final stops with its caller and stays closing without a settlement', async (t) => {
  const { f, close, state } = await answered(t);
  const started = performance.now();
  await assert.rejects(close(1_500));
  assert.ok(performance.now() - started >= 1_400);
  assert.equal(await state(), SESSION_STATES.CLOSING);
  assert.equal((await f.inspect())?.settled, undefined);
});

void test('a seller that refuses to close is not waited for', async (t) => {
  const { f, close, buyerReads } = await answered(t);
  f.rig.outage(true);
  buyerReads.total = 0;
  await assert.rejects(close(), { code: SESSION_CODES.UNAVAILABLE });
  assert.ok(buyerReads.total <= 2, `reads ${buyerReads.total}`);
});
