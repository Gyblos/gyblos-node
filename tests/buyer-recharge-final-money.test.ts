import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { waitingPorts } from '@gyblos/buyer/paid-stop';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { openChannelsAtomic } from '@gyblos/desktop/channel-rows';
import { parseDesktopChannels } from '@gyblos/desktop/channels-model';
import { buyerChannelRows } from '@gyblos/node/buyer-channels';
import { UnsentLongRequestError } from '@gyblos/node/buyer-session';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import { refundableAtomic } from '@gyblos/node/idle-deposit-release';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';
import { BatchClientError } from '@gyblos/transport-iroh/batch-client';

import { submitTopUp } from './support/channel-top-up';
import { rechargingPool } from './support/recharging-pool';

const BIG = 1998;
const DEPOSIT = '30000';
const HELD = '44400';
const LEFT = '30000';

async function unacknowledged(t: TestContext) {
  let spent = 0n;
  const left = async () =>
    (await f.rig.vm.balance(f.rig.vm.payer.address)) - spent;
  const f = await rechargingPool(t, {
    wallet: async () => String(await left()),
    async topUp(request) {
      if (f.sent.length === 1) await submitTopUp(f.rig, request.transaction);
      return sessionFail(SESSION_CODES.UNAVAILABLE);
    },
  });
  await f.ask(1798, BIG);
  await f.until(() => f.sent.length === 2);
  return { ...f, left, spendAll: async () => void (spent += await left()) };
}

void test('a recharge seen final counts as deposit and as money that returns although its seller never confirms it', async (t) => {
  const f = await unacknowledged(t);
  const check = async () => {
    const [entry] = await inspectBatchPool(f.paths);
    assert.ok(entry);
    assert.equal(entry.stored?.recharged?.depositAtomic, DEPOSIT);
    assert.equal(refundableAtomic(entry), BigInt(LEFT));
    const rows = buyerChannelRows([entry], f.clock.now);
    assert.equal(rows[0]?.depositAtomic, HELD);
    assert.equal(rows[0]?.state, BUYER_CHANNEL_STATES.OPEN);
    assert.equal(rows[0]?.returnsAtomic, LEFT);
    const shown = parseDesktopChannels({
      channels: rows.map((row) => ({
        ...row,
        withdrawRequested: false,
        models: [],
        closedAt: null,
      })),
      solLamports: null,
    });
    assert.ok(shown);
    assert.equal(openChannelsAtomic(shown.channels), BigInt(LEFT));
  };
  await check();
  await f.restart();
  await check();
});

async function onItsWay(t: TestContext) {
  const f = await rechargingPool(t, { topUp: () => new Promise(() => {}) });
  await f.ask(1798, BIG);
  await f.until(() => f.sent.length === 1);
  const shown = async () => {
    const [row] = buyerChannelRows(
      await inspectBatchPool(f.paths),
      f.clock.now,
    );
    assert.ok(row);
    return { state: row.state, depositAtomic: row.depositAtomic };
  };
  const check = () => f.host().returnExpired(AbortSignal.timeout(20_000));
  return { ...f, shown, check };
}
const { OPEN, RECHARGING } = BUYER_CHANNEL_STATES;

void test('a recharge on its way is shown until its result is known, also after a restart', async (t) => {
  const f = await onItsWay(t);
  const waiting = { state: RECHARGING, depositAtomic: DEPOSIT };
  assert.deepEqual(await f.shown(), waiting);
  f.clock.now += 2 * BATCH_SESSION_DEFAULTS.topUpExpiryMs;
  assert.deepEqual(await f.shown(), waiting);
  await f.restart();
  await f.check();
  assert.deepEqual(await f.shown(), waiting);
});

void test('a buyer that starts again sees that the recharge it left on its way is final', async (t) => {
  const f = await onItsWay(t);
  await f.restart();
  await submitTopUp(f.rig, f.sent[0]!.transaction);
  await f.check();
  assert.deepEqual(await f.shown(), { state: OPEN, depositAtomic: HELD });
});

void test('a buyer that starts again sees that the recharge it left on its way was lost', async (t) => {
  const f = await onItsWay(t);
  await f.restart();
  f.rig.vm.expire();
  await f.check();
  assert.deepEqual(await f.shown(), { state: OPEN, depositAtomic: DEPOSIT });
});

void test('a recharge is seen final although the check of its channel fails', async (t) => {
  const f = await onItsWay(t);
  f.rig.observe = async () => {
    throw new Error('synthetic RPC failure');
  };
  await f.restart();
  await submitTopUp(f.rig, f.sent[0]!.transaction);
  await f.check();
  assert.deepEqual(await f.shown(), { state: OPEN, depositAtomic: HELD });
});

void test('a chain that cannot be read leaves the recharge on its way', async (t) => {
  const f = await onItsWay(t);
  await f.restart();
  f.rig.vm.expire();
  f.rig.buyerOptions.chainDeposit = async () => {
    throw new Error('synthetic RPC failure');
  };
  await f.check();
  assert.deepEqual(await f.shown(), {
    state: RECHARGING,
    depositAtomic: DEPOSIT,
  });
});

void test('the money of a recharge seen final pays for the channel that replaces it', async (t) => {
  const f = await unacknowledged(t);
  const before = await f.stored();
  await f.spendAll();
  await assert.rejects(f.ask(BIG));
  const after = await f.stored();
  assert.notEqual(after?.snapshot.channelId, before?.snapshot.channelId);
  assert.equal(await f.left(), BigInt(LEFT));
});

void test('a question gets back the time it waited for a recharge', async (t) => {
  const waited: string[] = [];
  const f = await rechargingPool(t, {
    onWaited: (requestId) => void waited.push(requestId),
  });
  await f.ask(1750);
  assert.deepEqual(waited, []);
  await f.ask(BIG);
  assert.equal(waited.length, 1);
});

void test('the question clock starts again when a wait ends', () => {
  let refreshed = 0;
  const turn = { progress: () => void refreshed++ };
  const ports = waitingPorts({ selections: new Map([['asked', turn]]) });
  ports.onWaited('other');
  assert.equal(refreshed, 0);
  ports.onWaited('asked');
  assert.equal(refreshed, 1);
});

void test('a seller that does not answer in time is not blamed for refusing a long request', () => {
  const late = new BatchClientError(PAID_EXECUTION_CODES.TIMEOUT, true);
  const refused = new BatchClientError(PAID_EXECUTION_CODES.INVALID, true);
  const shown = (cause: Error) =>
    classifyPaidError(new UnsentLongRequestError('seller', cause));
  assert.equal(shown(late)?.code, PAID_EXECUTION_CODES.TIMEOUT);
  assert.equal(shown(late)?.neverSent, true);
  assert.equal(shown(late)?.detail, undefined);
  assert.match(shown(refused)?.detail ?? '', /long request/);
});
