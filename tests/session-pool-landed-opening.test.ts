import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  SESSION_STATES,
  type OpeningStatus,
} from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

async function openingPool(
  t: TestContext,
  status: (signal: AbortSignal) => OpeningStatus,
) {
  const fixture = await multisellerLoopback(null);
  t.after(fixture.close);
  Object.assign(fixture.a.buyerOptions, {
    openingStatus: async (_store: unknown, signal: AbortSignal) =>
      status(signal),
  });
  const buyer = createBuyerSessionPool(fixture.options);
  t.after(buyer.close);
  const seller = fixture.a.terms.sellerNodeId;
  const row = async () =>
    (await inspectBatchPool(fixture.paths)).find(
      (entry) => entry.terms.sellerNodeId === seller,
    );
  const sent = async () => {
    for (let attempts = 0; ; attempts++) {
      const found = await row();
      if (found?.stored?.openingPending) return found;
      if (attempts >= 500) assert.fail('the deposit was never sent');
      await delay(10);
    }
  };
  return { fixture, buyer, seller, row, sent };
}

void test(
  'a prepared channel is recorded open as soon as its deposit is confirmed',
  { timeout: 60_000 },
  async (t) => {
    const { fixture, buyer, row } = await openingPool(
      t,
      () => OPENING_STATUS.PRESENT,
    );
    const offer = fixture.offers[0]!;
    assert.equal(await buyer.prepare(await offer.quote(1), t.signal), true);
    const opened = await row();
    assert.equal(opened?.stored?.snapshot.state, SESSION_STATES.OPEN);
    assert.equal(opened.stored.openingPending, undefined);
    assert.equal(opened.requestId, null);
    assert.equal(opened.uncertain, false);
    await buyer.execute(await offer.quote(2), offer.input, t.signal);
    assert.equal(fixture.prepared(), 1);
  },
);

void test(
  'a live session whose preparation gave up records the deposit once the chain shows it',
  { timeout: 60_000 },
  async (t) => {
    let shown: OpeningStatus = OPENING_STATUS.UNKNOWN;
    const { fixture, buyer, seller, row, sent } = await openingPool(
      t,
      () => shown,
    );
    const stop = new AbortController();
    const preparing = buyer.prepare(
      await fixture.offers[0]!.quote(1),
      stop.signal,
    );
    preparing.catch(() => undefined);
    await sent();
    stop.abort();
    await assert.rejects(preparing);
    const left = await row();
    assert.equal(left?.requestId, null);
    assert.equal(left.uncertain, false);
    assert.equal(left.stored?.openingPending, true);

    assert.equal(await buyer.checkHeldOpening(seller, t.signal), true);
    assert.deepEqual(await row(), left);
    shown = OPENING_STATUS.PRESENT;
    assert.equal(await buyer.checkHeldOpening(seller, t.signal), true);
    const recorded = await row();
    assert.equal(recorded?.stored?.snapshot.state, SESSION_STATES.OPEN);
    assert.equal(recorded.stored.openingPending, undefined);
    assert.equal(fixture.prepared(), 1);
  },
);

for (const kind of ['preparation', 'question'])
  void test(
    `closing the buyer while a ${kind} opens its channel leaves no request on the row`,
    { timeout: 60_000 },
    async (t) => {
      const { fixture, buyer, row, sent } = await openingPool(
        t,
        () => OPENING_STATUS.UNKNOWN,
      );
      const offer = fixture.offers[0]!;
      const quote = await offer.quote(1);
      const inFlight =
        kind === 'question'
          ? buyer.execute(quote, offer.input, t.signal)
          : buyer.prepare(quote, t.signal);
      inFlight.catch(() => undefined);
      assert.notEqual((await sent()).requestId, null);
      await buyer.close();
      await assert.rejects(inFlight);
      const left = await row();
      assert.equal(left?.requestId, null);
      assert.equal(left.uncertain, false);
      assert.equal(left.stored?.openingPending, true);
    },
  );

for (const kind of ['preparation', 'question'])
  void test(
    `a live session keeps the marker of a deposit whose ${kind} is still in flight`,
    { timeout: 60_000 },
    async (t) => {
      const { fixture, buyer, seller, row, sent } = await openingPool(
        t,
        (signal) =>
          signal === t.signal ? OPENING_STATUS.PRESENT : OPENING_STATUS.UNKNOWN,
      );
      const offer = fixture.offers[0]!;
      const stop = new AbortController();
      const quote = await offer.quote(1);
      const inFlight =
        kind === 'question'
          ? buyer.execute(quote, offer.input, stop.signal)
          : buyer.prepare(quote, stop.signal);
      inFlight.catch(() => undefined);
      const before = await sent();
      assert.notEqual(before.requestId, null);
      assert.equal(await buyer.checkHeldOpening(seller, t.signal), true);
      assert.deepEqual(await row(), before);
      stop.abort();
      await assert.rejects(inFlight);
    },
  );
