import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { ClosedChannelQuoteError } from '@gyblos/node/batch-buyer';
import { BUYER_RECHARGE_DIAGNOSTICS } from '@gyblos/node/constants';
import { BATCH_QUESTION_STATE } from '@gyblos/payments-upto/batch-session';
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
      if (++answers > 1) void f.wire.close();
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

function endsAfter(t: TestContext, requests: number) {
  const { maxRequests, maxChannelRequests } = BATCH_SESSION_DEFAULTS;
  const { keepWhole } = BATCH_QUESTION_STATE;
  t.after(() => {
    Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests, maxChannelRequests });
    Object.assign(BATCH_QUESTION_STATE, { keepWhole });
  });
  Object.assign(BATCH_SESSION_DEFAULTS, {
    maxRequests: 2,
    maxChannelRequests: requests,
  });
  Object.assign(BATCH_QUESTION_STATE, { keepWhole: 1 });
}

for (const requests of [2, 4])
  void test(`a channel that runs low and took its ${requests} requests is replaced, not recharged, also when its journal holds fewer`, async (t) => {
    endsAfter(t, requests);
    const f = await rechargingPool(t);
    for (let index = 1; index < requests; index++) await f.ask(10);
    await f.ask(1798, BIG);
    const { state } = batchPoolChannelPaths(f.paths, f.rig.terms.sellerNodeId);
    const journal = JSON.parse(await readFile(state, 'utf8'));
    assert.equal(journal.folded?.count ?? 0, requests - 2);
    await assert.rejects(f.ask(BIG), ClosedChannelQuoteError);
    assert.deepEqual(f.sent, []);
    const closed = await f.stored();
    assert.equal(closed?.snapshot.state, SESSION_STATES.CLOSED);
    assert.equal(closed.recharged, undefined);
  });

void test('a channel that reaches its number of requests while its recharge has no reply is replaced once and returns all its money', async (t) => {
  endsAfter(t, 4);
  const f = await rechargingPool(t, {
    async topUp(request, send) {
      await send(request);
      return sessionFail(SESSION_CODES.UNAVAILABLE);
    },
  });
  await f.ask(10);
  await f.ask(1798, BIG);
  await f.until(() => f.sent.length === 1);
  await f.ask(10);
  await f.ask(10);
  const spent = BigInt((await f.stored())?.snapshot.cumulativeAtomic ?? 0);
  await assert.rejects(f.ask(BIG), ClosedChannelQuoteError);
  assert.equal(new Set(f.sent.map((sent) => sent.transaction)).size, 1);
  const closed = await f.stored();
  assert.equal(closed?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(
    await f.rig.vm.balance(f.rig.vm.payer.address),
    200_000n - spent,
  );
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
