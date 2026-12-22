import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { poolWalletFunding } from '@gyblos/node/buyer-wallet-check';
import {
  inspectBatchPool,
  unrecordedKeyCharge,
} from '@gyblos/payments-upto/batch-session';
import { OPENING_STATUS } from '@gyblos/protocol/payment-session';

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

void test('a key reservation is free only when no record of its seller holds the question', async (t) => {
  const fixture = await multisellerLoopback();
  t.after(fixture.close);
  const [first] = fixture.offers;
  assert.ok(first);
  const sellerNodeId = fixture.a.terms.sellerNodeId;
  const quote = await first.quote(1);
  const { requestId } = quote.offer;
  const lost = (await first.quote(2)).offer.requestId;
  const charge = (id: string) =>
    unrecordedKeyCharge(fixture.paths, { requestId: id, sellerNodeId });
  assert.equal(await charge(requestId), '0');
  const buyer = createBuyerSessionPool(fixture.options);
  t.after(buyer.close);
  await buyer.execute(quote, first.input, t.signal);
  assert.equal(await charge(requestId), undefined);
  assert.equal(await charge(lost), '0');
  await buyer.settle(t.signal);
  assert.equal(await charge(requestId), undefined);
  assert.equal(await charge(lost), '0');
});

void test('a question cut in the pool before its journal keeps the key reservation in doubt', async (t) => {
  const { fixture, row } = await usedChannelCut(t);
  const requestId = (await row())?.requestId;
  assert.ok(requestId);
  assert.equal(
    await unrecordedKeyCharge(fixture.paths, {
      requestId,
      sellerNodeId: fixture.a.terms.sellerNodeId,
    }),
    undefined,
  );
});

void test('the buyer clears a doubt by itself, without any question', async (t) => {
  const { fixture, buyer, row } = await usedChannelCut(t);
  await buyer.followDoubts();
  for (let left = 100; (await row())?.uncertain; left--) {
    assert.ok(left > 0, 'nobody cleared the doubt');
    await delay(50);
  }
  assert.equal((await row())?.requestId, null);
  assert.deepEqual(fixture.a.calls, ['deposit']);
});

void test('a deposit in doubt is never spent on another seller, even while the wallet still shows it', async (t) => {
  const fixture = await multisellerLoopback(
    null,
    '10000',
    poolWalletFunding(async (_terms, _signal, unconfirmed) =>
      String(
        unconfirmed.reduce(
          (left, deposit) => left - BigInt(deposit.depositAtomic),
          10_000n,
        ),
      ),
    ),
  );
  t.after(fixture.close);
  Object.assign(fixture.a.buyerOptions, {
    openingStatus: async () => OPENING_STATUS.UNKNOWN,
  });
  const buyer = createBuyerSessionPool(fixture.options);
  t.after(buyer.close);
  const [first, second] = fixture.offers;
  assert.ok(first && second);
  const stop = new AbortController();
  const opening = buyer.execute(await first.quote(1), first.input, stop.signal);
  opening.catch(() => undefined);
  for (let left = 500; !fixture.a.calls.length; left--) {
    assert.ok(left > 0, 'the deposit was never sent');
    await delay(10);
  }
  stop.abort();
  await assert.rejects(opening);
  await assert.rejects(
    buyer.execute(
      await second.quote(2),
      second.input,
      AbortSignal.timeout(WAIT_MS),
    ),
    InsufficientWalletBalanceError,
  );
  assert.equal(second.generations(), 0);
  assert.deepEqual(fixture.a.calls, ['deposit']);
  assert.deepEqual(fixture.b.calls, []);
});
