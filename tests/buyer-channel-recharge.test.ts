import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { openFunds } from '@gyblos/buyer/paid-answer';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { BUYER_RECHARGE_DIAGNOSTICS } from '@gyblos/node/constants';
import { refundableAtomic } from '@gyblos/node/idle-deposit-release';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { submitTopUp } from './support/channel-top-up';
import { abandonWhileWaiting, rechargingPool } from './support/recharging-pool';

const BIG = 1998;
const FIRST = 1750;
const DEPOSIT = '30000';
const signal = (ms = 10_000) => AbortSignal.timeout(ms);

void test('an answer that leaves too little recharges the channel in the background and the next question uses it', async (t) => {
  const f = await rechargingPool(t);
  await f.ask(1798, BIG);
  const { recharged, snapshot } = await f.until(
    (row) => !!row.recharged && !row.recharged.pendingAtomic,
  );
  assert.equal(recharged?.depositAtomic, '44400');
  assert.equal(snapshot.cumulativeAtomic, '14400');
  const { channelId } = snapshot;
  const second = await f.ask(BIG);
  assert.equal(second.approval.depositAtomic, '44400');
  assert.equal(second.approval.cumulativeAtomic, '30400');
  assert.equal((await f.stored())?.snapshot.channelId, channelId);
  assert.equal(f.sent.length >= 1, true);
});

void test('a dearer seller chosen for its open channel is never sent a recharge', async (t) => {
  const f = await rechargingPool(t, { dearer: true });
  await f.ask(1798, BIG);
  await assert.rejects(f.ask(BIG));
  await f.host().close();
  assert.deepEqual(f.sent, []);
  assert.equal((await f.stored())?.recharged, undefined);
});

void test('an answer that leaves enough for another one sends no recharge', async (t) => {
  const f = await rechargingPool(t);
  await f.ask(100);
  await f.ask(100);
  assert.deepEqual(f.sent, []);
  assert.equal((await f.stored())?.recharged, undefined);
});

void test('a question that does not fit waits for the recharge and is answered on the same channel', async (t) => {
  const f = await rechargingPool(t);
  await f.ask(FIRST);
  const before = await f.stored();
  assert.equal(before?.recharged, undefined);
  const { approval } = await f.ask(BIG);
  assert.equal(f.sent.length, 1);
  assert.equal(approval.cumulativeAtomic, '30016');
  assert.equal(
    (await f.stored())?.snapshot.channelId,
    before?.snapshot.channelId,
  );
});

void test('two simultaneous questions wait for a recharge and each spends once on the same sequential channel', async (t) => {
  const release = batchDeferred<void>();
  let generations = 0;
  const f = await rechargingPool(t, {
    async generating() {
      generations++;
    },
    async topUp(request, send) {
      await release.promise;
      return send(request);
    },
  });
  t.after(() => release.resolve());
  await f.ask(1798, BIG);
  const { snapshot } = await f.until((row) => !!row.recharged?.pendingAtomic);
  const submitted = t.mock.method(f.host(), 'execute');
  const both = Promise.all([f.ask(BIG), f.ask(BIG)]);
  try {
    await Promise.race([f.until(() => submitted.mock.callCount() === 2), both]);
    assert.equal(generations, 1);
    assert.equal((await f.stored())?.snapshot.cumulativeAtomic, '14400');
  } finally {
    release.resolve();
  }
  const answers = await both;
  await f.host().close();
  assert.equal(generations, 3);
  assert.deepEqual(
    answers.map(({ approval }) => approval.approvedAtomic),
    ['16000', '16000'],
  );
  assert.deepEqual(
    answers.map(({ approval }) => approval.cumulativeAtomic).sort(),
    ['30400', '46400'],
  );
  assert.deepEqual(
    answers.map(({ approval }) => approval.depositAtomic).sort(),
    ['44400', '60400'],
  );
  const stored = await f.stored();
  assert.equal(stored?.snapshot.channelId, snapshot.channelId);
  assert.equal(new Set(f.sent.map((each) => each.transaction)).size, 2);
});

void test('a question that does not fit joins the recharge already running', async (t) => {
  const release = batchDeferred<void>();
  const f = await rechargingPool(t, {
    async topUp(request, send) {
      await release.promise;
      return send(request);
    },
  });
  await f.ask(1798, BIG);
  await f.until((row) => !!row.recharged?.pendingAtomic);
  const asked = f.ask(BIG);
  setTimeout(release.resolve, 100);
  assert.equal((await asked).approval.cumulativeAtomic, '30400');
});

for (const [name, options, sent] of [
  ['a seller that cannot recharge', { supported: false }, 0],
  [
    'a seller that refuses the recharge',
    { topUp: async () => sessionFail(SESSION_CODES.UNVERIFIED) },
    1,
  ],
] as const)
  void test(`${name} leaves the question on the close and open path`, async (t) => {
    const f = await rechargingPool(t, options);
    await f.ask(FIRST);
    const before = await f.stored();
    await assert.rejects(f.ask(BIG));
    const stored = await f.stored();
    assert.notEqual(stored?.snapshot.channelId, before?.snapshot.channelId);
    assert.equal(f.sent.length, sent);
    const closed = await f.rig.observe(before?.snapshot.channelId ?? '');
    assert.equal(closed?.chargedAtomic, '14016');
    const codes = f.events.map((event) => event.code);
    assert.ok(codes.includes(BUYER_RECHARGE_DIAGNOSTICS.codes.FAILED));
    const { transaction } = f.sent[0] ?? {};
    if (transaction)
      assert.equal(JSON.stringify(f.events).includes(transaction), false);
  });

void test('a wallet without enough balance signs no recharge', async (t) => {
  let balance = '100000';
  const f = await rechargingPool(t, { wallet: async () => balance });
  await f.ask(FIRST);
  balance = '9999';
  await assert.rejects(f.ask(BIG));
  assert.deepEqual(f.sent, []);
  assert.equal((await f.stored())?.recharged, undefined);
});

void test('only automatic replacement recharges a channel', async (t) => {
  for (const policy of [
    { whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK },
    {
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      renewalBudgetAtomic: '1000000',
      automaticChannels: false,
    },
  ]) {
    const f = await rechargingPool(t, { policy });
    await f.ask(1798, BIG);
    await assert.rejects(f.ask(BIG));
    assert.deepEqual(f.sent, []);
  }
});

void test('a recharge whose reply is lost is found on the chain', async (t) => {
  let replies = 0;
  const f = await rechargingPool(t, {
    async topUp(request, send) {
      const total = await send(request);
      return replies++ > 0 ? total : sessionFail(SESSION_CODES.UNAVAILABLE);
    },
  });
  await f.ask(1798, BIG);
  const { recharged } = await f.until(
    (row) => row.recharged?.depositAtomic === '44400',
  );
  assert.equal(recharged?.pendingAtomic, undefined);
  assert.equal(new Set(f.sent.map((each) => each.transaction)).size, 1);
});

void test('a seller that never recorded a landed recharge is told again before the next question', async (t) => {
  let calls = 0;
  const f = await rechargingPool(t, {
    async topUp(request, send) {
      if (calls++ > 0) return send(request);
      await submitTopUp(f.rig, request.transaction);
      return sessionFail(SESSION_CODES.UNAVAILABLE);
    },
  });
  await f.ask(1798, BIG);
  await f.until((row) => row.recharged?.depositAtomic === '44400');
  const { approval } = await f.ask(BIG);
  assert.equal(approval.cumulativeAtomic, '30400');
  assert.equal(calls, 2);
});

void test('a recharge that was in flight when the app closed is settled after the next answer', async (t) => {
  const release = batchDeferred<void>();
  const f = await rechargingPool(t, {
    async topUp(request, send) {
      const total = await send(request);
      await release.promise;
      return total;
    },
  });
  await f.ask(1798, BIG);
  await f.until((row) => !!row.recharged?.pendingAtomic && f.sent.length === 1);
  await f.restart();
  release.resolve();
  assert.equal((await f.stored())?.recharged?.depositAtomic, DEPOSIT);
  await f.ask(10);
  await f.until((row) => row.recharged?.depositAtomic === '44400');
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[0]?.transaction, f.sent[1]?.transaction);
});

void test('a landed recharge that the seller never acknowledges leaves the question on the close and open path', async (t) => {
  const f = await rechargingPool(t, {
    async topUp(request) {
      if (f.sent.length === 1) await submitTopUp(f.rig, request.transaction);
      return sessionFail(SESSION_CODES.UNAVAILABLE);
    },
  });
  await f.ask(1798, BIG);
  await f.until(() => f.sent.length === 2);
  const before = await f.stored();
  assert.equal(before?.recharged?.depositAtomic, DEPOSIT);
  assert.equal(before?.recharged?.pendingAtomic, '14400');
  await assert.rejects(f.ask(BIG));
  const channelId = before?.snapshot.channelId ?? '';
  assert.notEqual((await f.stored())?.snapshot.channelId, channelId);
  const closed = await f.rig.observe(channelId);
  assert.equal(closed?.chargedAtomic, '14400');
  assert.equal(closed?.refundedAtomic, '30000');
});

void test('a landed recharge is told again after the app closed before the seller acknowledged it', async (t) => {
  const release = batchDeferred<void>();
  const f = await rechargingPool(t, {
    async topUp(request, send) {
      if (f.sent.length === 1) {
        await submitTopUp(f.rig, request.transaction);
        return sessionFail(SESSION_CODES.UNAVAILABLE);
      }
      if (f.sent.length === 2) await release.promise;
      return send(request);
    },
  });
  t.after(() => release.resolve());
  await f.ask(1798, BIG);
  await f.until(() => f.sent.length === 2);
  await f.restart();
  const { approval } = await f.ask(BIG);
  assert.equal(approval.cumulativeAtomic, '30400');
  assert.equal(approval.depositAtomic, '44400');
  assert.equal(new Set(f.sent.map((each) => each.transaction)).size, 1);
});

void test('a question asked again does not start the wait for the same recharge over', async (t) => {
  const f = await rechargingPool(t, { topUp: () => new Promise(() => {}) });
  await f.ask(1798, BIG);
  await f.until(() => f.sent.length === 1);
  const { channelId } = (await f.stored())?.snapshot ?? {};
  await abandonWhileWaiting(t, f, BIG);
  assert.equal((await f.stored())?.snapshot.channelId, channelId);
  f.clock.now += 60_000;
  const started = performance.now();
  await assert.rejects(f.ask(BIG));
  assert.ok(performance.now() - started < 15_000);
  assert.notEqual((await f.stored())?.snapshot.channelId, channelId);
});

void test('a failed recharge is not tried again on the channel for a minute', async (t) => {
  const f = await rechargingPool(t, { supported: false });
  await f.ask(1798, BIG);
  await f.until(() => f.events.length === 1);
  await f.ask(10, 1940);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(f.events.length, 1);
  f.clock.now += 60_000;
  await f.ask(10, 1930);
  await f.until(() => f.events.length === 2);
});

void test('a recharged channel answers in parts beyond its first deposit', async (t) => {
  const f = await rechargingPool(t, { blocks: true });
  await f.ask(1798, BIG);
  await f.until((row) => row.recharged?.depositAtomic === '44400');
  const { approval } = await f.ask(BIG);
  assert.equal(approval.depositAtomic, '44400');
  assert.equal(approval.cumulativeAtomic, '30400');
});

void test('a slow wallet balance read does not delay a question that fits', async (t) => {
  const reading = batchDeferred<void>();
  const release = batchDeferred<void>();
  let hold = false;
  const f = await rechargingPool(t, {
    async wallet() {
      if (hold) {
        reading.resolve();
        await release.promise;
      }
      return '100000';
    },
    generating: async () => void (hold = true),
  });
  t.after(() => release.resolve());
  await f.ask(1798, BIG);
  await reading.promise;
  assert.equal((await f.ask(10)).approval.approvedAtomic, '96');
  release.resolve();
  await f.until((row) => row.recharged?.depositAtomic !== undefined);
});

void test('a recharged channel shows its real balance to eligibility, funding and idle release', async (t) => {
  const f = await rechargingPool(t);
  await f.ask(1798, BIG);
  await f.until((row) => row.recharged?.depositAtomic === '44400');
  await f.host().close();
  const [row] = await inspectBatchPool(f.paths);
  assert.ok(row);
  assert.equal(refundableAtomic(row), 30_000n);
  const { terms } = f.rig;
  const rows = async () => [row];
  const now = () => f.clock.now;
  assert.equal(
    await openFunds(DEPOSIT, rows, now)(terms.sellerNodeId),
    '30000',
  );
  const eligible = await paidChannelEligibility(
    { GYBLOS_HOME: join(f.rig.root, 'multi') },
    {
      payer: terms.buyer,
      network: terms.network,
      mint: terms.mint,
      nodeId: terms.sellerNodeId,
      owner: terms.owner,
      maxAtomic: '16000',
    },
    now,
    async () => SESSION_STATES.OPEN,
    signal(),
  );
  assert.equal(eligible.blocker, null);
  assert.equal(eligible.channelRemainingAtomic, '30000');
});
