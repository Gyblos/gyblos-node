import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { ClosedChannelQuoteError } from '@gyblos/node/batch-buyer';
import { BUYER_RECHARGE_DIAGNOSTICS } from '@gyblos/node/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import {
  abandonWhileWaiting,
  holdChainRead,
  rechargingPool,
  whileClosing,
} from './support/recharging-pool';

const BIG = 1998;
const FIRST = 1750;
const { FAILED } = BUYER_RECHARGE_DIAGNOSTICS.codes;
const signal = (ms = 10_000) => AbortSignal.timeout(ms);

void test('a payment in doubt stops a recharge that was not signed yet', async (t) => {
  let answers = 0;
  const f = await rechargingPool(t, {
    async generating() {
      if (++answers > 1) f.wire.reset();
    },
  });
  const { reading, release } = holdChainRead(f);
  await f.ask(1798, BIG);
  await reading.promise;
  await assert.rejects(f.ask(10));
  assert.notEqual((await f.stored())?.snapshot.reservedAtomic, '0');
  release.resolve();
  await f.until(() => f.events.some(({ code }) => code === FAILED));
  assert.deepEqual(f.sent, []);
  assert.equal((await f.stored())?.recharged, undefined);
});

void test('an answer whose approval is in doubt starts no recharge', async (t) => {
  const f = await rechargingPool(t);
  f.loseAcceptance();
  await f.ask(1798, BIG).catch(() => undefined);
  assert.equal((await f.stored())?.pending, true);
  assert.equal((await f.stored())?.snapshot.reservedAtomic, '0');
  await f.until(() => f.events.some(({ code }) => code === FAILED));
  assert.deepEqual(f.sent, []);
  assert.equal((await f.stored())?.recharged, undefined);
});

void test('closing the channel stops a recharge that was not signed yet', async (t) => {
  const f = await rechargingPool(t);
  const { reading, release } = holdChainRead(f);
  await f.ask(1798, BIG);
  await reading.promise;
  whileClosing(f, release.resolve);
  await f.host().closeChannel(f.rig.terms.sellerNodeId, signal());
  assert.deepEqual(f.sent, []);
  const closed = await f.stored();
  assert.equal(closed?.recharged, undefined);
  assert.equal(closed?.settlementRefundAtomic, '15600');
});

void test('replacing the channel stops a recharge that was not signed yet', async (t) => {
  const f = await rechargingPool(t);
  const { reading, release } = holdChainRead(f);
  await f.ask(1798, BIG);
  await reading.promise;
  whileClosing(f, release.resolve);
  await abandonWhileWaiting(t, f, BIG);
  f.clock.now += 60_000;
  await assert.rejects(f.ask(BIG));
  assert.deepEqual(f.sent, []);
});

void test('a channel that runs low and is full of requests is replaced, not recharged', async (t) => {
  const { maxRequests } = BATCH_SESSION_DEFAULTS;
  Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests: 2 });
  t.after(() => Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests }));
  const f = await rechargingPool(t);
  await f.ask(10);
  await f.ask(1798, BIG);
  await assert.rejects(f.ask(BIG), ClosedChannelQuoteError);
  assert.deepEqual(f.sent, []);
  const closed = await f.stored();
  assert.equal(closed?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(closed.recharged, undefined);
});

void test('the close after an interrupted answer stops a recharge that was not signed yet', async (t) => {
  let answers = 0;
  const f = await rechargingPool(t, {
    blocks: true,
    async generating(input) {
      if (++answers === 1) return;
      await input.onText?.('x '.repeat(700));
      await new Promise((resolve) => setTimeout(resolve, 200));
      throw new Error('Synthetic engine failure');
    },
  });
  const { reading, release } = holdChainRead(f);
  await f.ask(1798, BIG);
  await reading.promise;
  let closing = false;
  whileClosing(f, () => {
    closing = true;
    release.resolve();
  });
  await assert.rejects(f.ask(1500));
  assert.equal(closing, true);
  await f.host().close();
  assert.deepEqual(f.sent, []);
  assert.equal((await f.stored())?.recharged, undefined);
});

void test('a recharge waits for the approval of a question in progress', async (t) => {
  const f = await rechargingPool(t, { topUpIdleMs: 200 });
  const { reading, release } = holdChainRead(f);
  await f.ask(1798, BIG);
  await reading.promise;
  const seller = f.rig.seller();
  const accept = seller.accept.bind(seller);
  seller.accept = async (...args) => {
    release.resolve();
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.deepEqual(f.sent, []);
    return accept(...args);
  };
  await f.ask(10);
  await f.until((row) => row.recharged?.depositAtomic === '44496');
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.events, []);
});

void test('a recharge that is slow to prepare still reaches the seller', async (t) => {
  const f = await rechargingPool(t, { topUpIdleMs: 200 });
  const { reading, release } = holdChainRead(f);
  await f.ask(1798, BIG);
  await reading.promise;
  await new Promise((resolve) => setTimeout(resolve, 400));
  release.resolve();
  await f.until((row) => row.recharged?.depositAtomic === '44400');
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.events, []);
});

void test('a channel whose close got no answer is not recharged later', async (t) => {
  const f = await rechargingPool(t);
  await f.ask(FIRST);
  const answered = batchDeferred<void>();
  const abandoned = new AbortController();
  const seller = f.rig.seller();
  const close = seller.close.bind(seller);
  seller.close = async () => {
    abandoned.abort();
    await answered.promise;
    return close();
  };
  try {
    await assert.rejects(
      f.host().closeChannel(f.rig.terms.sellerNodeId, abandoned.signal),
    );
    f.clock.now += 120_000;
    await f.ask(BIG, BIG, signal(3000)).catch(() => undefined);
    assert.deepEqual(f.sent, []);
    assert.equal((await f.stored())?.recharged, undefined);
  } finally {
    answered.resolve();
  }
});

void test('a retired channel is not recharged', async (t) => {
  let retired = false;
  const f = await rechargingPool(t, {
    retired: () => retired,
    generating: async () => void (retired = true),
  });
  await f.ask(1798, BIG);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(f.sent, []);
});

void test('replacing a recharged channel counts its whole refund toward the next deposit', async (t) => {
  let balance = '100000';
  const f = await rechargingPool(t, { wallet: async () => balance });
  const read = f.rig.buyerOptions.chainDeposit;
  assert.ok(read);
  let down = false;
  f.rig.buyerOptions.chainDeposit = async (...args) =>
    down ? sessionFail(SESSION_CODES.UNAVAILABLE) : read(...args);
  await f.ask(1798, BIG);
  await f.until((row) => row.recharged?.depositAtomic === '44400');
  const { channelId } = (await f.stored())?.snapshot ?? {};
  await f.ask(1748);
  down = true;
  balance = '14500';
  whileClosing(f, () => (balance = '40000'));
  await assert.rejects(f.ask(2040));
  assert.notEqual((await f.stored())?.snapshot.channelId, channelId);
});
