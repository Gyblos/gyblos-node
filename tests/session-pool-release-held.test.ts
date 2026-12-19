import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { OPENING_STATUS } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

type Fixture = Awaited<ReturnType<typeof multisellerLoopback>>;
type Pool = ReturnType<typeof createBuyerSessionPool>;

async function sellerOpeningPending(fixture: Fixture) {
  return (await inspectBatchPool(fixture.paths)).some(
    (row) =>
      row.terms.sellerNodeId === fixture.a.terms.sellerNodeId &&
      row.stored?.openingPending === true,
  );
}

async function holdSellerOpening(fixture: Fixture, buyer: Pool) {
  const controller = new AbortController();
  const attempt = buyer.execute(
    await fixture.offers[0]!.quote(1),
    fixture.offers[0]!.input,
    controller.signal,
  );
  attempt.catch(() => undefined);
  for (let attempts = 0; !(await sellerOpeningPending(fixture)); attempts++) {
    if (attempts >= 500) assert.fail('the opening was never sent');
    await delay(10);
  }
  controller.abort();
  await assert.rejects(attempt, {
    name: 'BatchChannelError',
    code: PAID_EXECUTION_CODES.CANCELLED,
  });
  assert.equal(await sellerOpeningPending(fixture), true);
}

void test('a held-opening release refuses an unknown seller and a landed channel', async (t) => {
  const fixture = await multisellerLoopback();
  const buyer = createBuyerSessionPool(fixture.options);
  t.after(async () => {
    await buyer.close();
    await fixture.close();
  });
  Object.assign(fixture.a.buyerOptions, {
    openingStatus: async () => OPENING_STATUS.PRESENT,
  });
  await buyer.execute(
    await fixture.offers[0]!.quote(1),
    fixture.offers[0]!.input,
    new AbortController().signal,
  );
  const before = await inspectBatchPool(fixture.paths);
  assert.equal(
    before.some((row) => row.stored?.openingPending === true),
    false,
  );
  const signal = new AbortController().signal;

  assert.equal(await buyer.releaseHeldOpening('ff'.repeat(32), signal), false);
  assert.equal(
    await buyer.releaseHeldOpening(fixture.a.terms.sellerNodeId, signal),
    false,
  );
  assert.deepEqual(await inspectBatchPool(fixture.paths), before);
});

void test('a held-opening release refuses an unconfirmed opening that is not proven absent', async (t) => {
  const fixture = await multisellerLoopback();
  const buyer = createBuyerSessionPool(fixture.options);
  t.after(async () => {
    await buyer.close();
    await fixture.close();
  });
  Object.assign(fixture.a.buyerOptions, {
    openingStatus: async () => OPENING_STATUS.UNKNOWN,
  });
  await holdSellerOpening(fixture, buyer);
  const before = await inspectBatchPool(fixture.paths);
  const signal = new AbortController().signal;

  assert.equal(await buyer.releaseHeldOpening('ff'.repeat(32), signal), false);
  assert.equal(
    await buyer.releaseHeldOpening(fixture.a.terms.sellerNodeId, signal),
    false,
  );
  assert.deepEqual(await inspectBatchPool(fixture.paths), before);
});

void test('a held opening whose absence is proven later is released through the pool port', async (t) => {
  const fixture = await multisellerLoopback();
  const buyer = createBuyerSessionPool(fixture.options);
  t.after(async () => {
    await buyer.close();
    await fixture.close();
  });
  let proven = false;
  Object.assign(fixture.a.buyerOptions, {
    openingStatus: async () =>
      proven ? OPENING_STATUS.ABSENT : OPENING_STATUS.UNKNOWN,
  });
  await holdSellerOpening(fixture, buyer);
  proven = true;
  const signal = new AbortController().signal;

  assert.equal(
    await buyer.releaseHeldOpening(fixture.a.terms.sellerNodeId, signal),
    true,
  );
  assert.equal(
    await buyer.releaseHeldOpening(fixture.a.terms.sellerNodeId, signal),
    false,
  );
  assert.equal(await sellerOpeningPending(fixture), true);
});

void test('a seller with no live owner in this process answers that it holds nothing', async (t) => {
  const fixture = await multisellerLoopback();
  const buyer = createBuyerSessionPool(fixture.options);
  t.after(async () => {
    await buyer.close();
    await fixture.close();
  });

  assert.equal(
    await buyer.checkHeldOpening(
      fixture.a.terms.sellerNodeId,
      new AbortController().signal,
    ),
    false,
  );
});

void test('a live owner with an unconfirmed opening answers that it holds the journal and keeps its opening', async (t) => {
  const fixture = await multisellerLoopback();
  const buyer = createBuyerSessionPool(fixture.options);
  t.after(async () => {
    await buyer.close();
    await fixture.close();
  });
  Object.assign(fixture.a.buyerOptions, {
    openingStatus: async () => OPENING_STATUS.UNKNOWN,
  });
  await holdSellerOpening(fixture, buyer);
  const before = await inspectBatchPool(fixture.paths);
  const signal = new AbortController().signal;

  assert.equal(
    await buyer.checkHeldOpening(fixture.a.terms.sellerNodeId, signal),
    true,
  );
  assert.deepEqual(await inspectBatchPool(fixture.paths), before);
  assert.equal(await sellerOpeningPending(fixture), true);
  assert.equal(
    await buyer.releaseHeldOpening(fixture.a.terms.sellerNodeId, signal),
    false,
  );
});

void test('a live owner whose absence is proven answers that it holds the journal and clears its owner', async (t) => {
  const fixture = await multisellerLoopback();
  const buyer = createBuyerSessionPool(fixture.options);
  t.after(async () => {
    await buyer.close();
    await fixture.close();
  });
  let proven = false;
  Object.assign(fixture.a.buyerOptions, {
    openingStatus: async () =>
      proven ? OPENING_STATUS.ABSENT : OPENING_STATUS.UNKNOWN,
  });
  await holdSellerOpening(fixture, buyer);
  proven = true;
  const signal = new AbortController().signal;

  assert.equal(
    await buyer.checkHeldOpening(fixture.a.terms.sellerNodeId, signal),
    true,
  );
  assert.equal(
    await buyer.releaseHeldOpening(fixture.a.terms.sellerNodeId, signal),
    false,
  );
  assert.equal(await sellerOpeningPending(fixture), true);
});
