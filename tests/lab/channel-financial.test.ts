import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { WITHDRAW_STEPS } from '@gyblos/payments-upto';
import {
  inspectBatchSession,
  recoverBatchBuyer,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
  SESSION_TOP_UP_STATUS,
} from '@gyblos/protocol/payment-session';

import { batchNativeFinancial } from '../support/batch-native';
import { recoveryOptions } from '../support/recharged-channel';
import { rechargingPool } from '../support/recharging-pool';
import { blockIntent } from '../support/session-block-intent';

function request(id: number, maxAtomic: string) {
  return {
    requestId: String(id).padStart(32, '0'),
    requestDigest: String(id).padStart(64, '0'),
    maxAtomic,
  };
}
async function fixture(t: TestContext) {
  const clock = { now: 1_800_000_000_000 };
  t.mock.method(Date, 'now', () => clock.now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('Offline VM only'),
  );
  const rig = await batchNativeFinancial(
    () => clock.now,
    { buyerNodeId: '12'.repeat(32), sellerNodeId: '34'.repeat(32) },
    { depositAtomic: '30000', maxInFlight: 4 },
  );
  t.after(() => rig.dispose());
  rig.sellerOptions.pollMs = 600_000;
  await rig.restart();
  const peer = rig.terms.buyerNodeId;
  await rig.seller().open(await rig.buyer.open());
  const reserve = async (row: ReturnType<typeof request>) => {
    await rig.buyer.beginBlocks(row);
    await rig.seller().reserveBlocks(row, peer);
  };
  const accept = async (intent: ReturnType<typeof blockIntent>) => {
    await rig.seller().checkpoint(intent);
    const voucher = await rig.buyer.approveBlock(
      intent,
      intent.bill.chargedAtomic,
    );
    await rig.seller().acceptBlock(intent, voucher, peer);
    await rig.buyer.acknowledgeBlock(intent);
    if (intent.terminal)
      await rig.seller().releaseBlocks(intent.bill.requestId);
  };
  const time = (value: number) => {
    clock.now = value;
    rig.vm.time(Math.floor(value / 1000));
  };
  return { clock, rig, reserve, accept, time, peer };
}

void test('F06 two holds consume only confirmed collateral while a single top-up loses its acknowledgement', async (t) => {
  const { rig, reserve, accept, peer } = await fixture(t);
  const a = request(1, '12000');
  const b = request(2, '12000');
  const c = request(3, '6000');
  const d = request(4, '10000');
  await reserve(a);
  await reserve(b);
  await accept(blockIntent(a, 0, '12000', true));
  const buyer = rig.buyer;
  const seller = rig.seller();
  const topUp = buyer.topUp;
  assert.ok(topUp && seller.topUp);
  const sign = await topUp.prepare(t.signal);
  const recharge = await sign('12000');
  await assert.rejects(topUp.prepare(t.signal), { code: SESSION_CODES.BUSY });
  await reserve(c);
  await assert.rejects(buyer.beginBlocks(d), { code: SESSION_CODES.LIMIT });
  const sends = rig.vm.sends();
  assert.equal(await seller.topUp(recharge, peer), '42000');
  assert.equal(
    await topUp.settle(false, t.signal),
    SESSION_TOP_UP_STATUS.LANDED,
  );
  assert.equal(buyer.depositAtomic?.(), '30000');
  await assert.rejects(buyer.beginBlocks(d), { code: SESSION_CODES.LIMIT });
  await assert.rejects(seller.close(), { code: SESSION_CODES.BUSY });
  assert.equal(await seller.topUp(recharge, peer), '42000');
  assert.equal(
    await topUp.settle(true, t.signal),
    SESSION_TOP_UP_STATUS.SETTLED,
  );
  assert.equal(rig.vm.sends(), sends + 1);
  assert.equal(buyer.depositAtomic?.(), '42000');
  await reserve(d);
  assert.equal(buyer.snapshot().reservedAtomic, '28000');
  await accept(blockIntent(d, 0, '9000', true, '12000'));
  await accept(blockIntent(c, 0, '6000', true, '21000'));
  await accept(blockIntent(b, 0, '11000', true, '27000'));
  assert.equal(buyer.snapshot().reservedAtomic, '0');
  const settlement = await seller.close();
  assert.equal(settlement.chargedAtomic, '38000');
  assert.equal(settlement.refundedAtomic, '4000');
  assert.deepEqual(await buyer.reconcile(rig.observe), settlement);
  assert.equal(
    await rig.vm.balance(rig.terms.buyer),
    rig.before.buyer - 38000n,
  );
});

void test('F07 expiry during generation fences new signatures and preserves one forced close through the VM grace period', async (t) => {
  const { clock, rig, reserve, accept, time } = await fixture(t);
  const active = request(1, '12000');
  const generating = request(2, '12000');
  await reserve(active);
  await reserve(generating);
  await accept(blockIntent(active, 0, '9000'));
  const pending = blockIntent(generating, 0, '6000', true, '9000');
  await rig.seller().checkpoint(pending);
  const before = rig.vm.sends();
  time(rig.terms.expiresAt);
  await assert.rejects(rig.buyer.approveBlock(pending, '6000'), {
    code: SESSION_CODES.CLOSED,
  });
  await assert.rejects(rig.buyer.beginBlocks(request(3, '100')), {
    code: SESSION_CODES.CLOSED,
  });
  assert.equal(rig.buyer.snapshot().cumulativeAtomic, '9000');
  assert.equal(rig.vm.sends(), before);
  await forcedClose(rig, clock, '9000');
});

void test('F07 an engine reaching expiry cannot debit its output or release the existing commitment early', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('Offline VM only'),
  );
  let generations = 0;
  const f = await rechargingPool(t, {
    blocks: true,
    blockWindow: 3,
    generating: async () => {
      if (++generations === 2) {
        f.clock.now = f.rig.terms.expiresAt;
        f.rig.vm.time(Math.floor(f.clock.now / 1000));
      }
    },
  });
  const { rig, clock } = f;
  const first = await f.ask(50);
  const before = rig.vm.sends();
  await assert.rejects(f.ask(50));
  assert.equal(generations, 2);
  await f.host().close();
  assert.equal(rig.vm.sends(), before);
  assert.equal(f.sent.length, 0);
  assert.equal(first.approval.approvedAtomic, '416');
  await forcedClose(
    rig,
    clock,
    '416',
    batchPoolChannelPaths(f.paths, rig.terms.sellerNodeId),
  );
});

async function forcedClose(
  rig: Awaited<ReturnType<typeof batchNativeFinancial>>,
  clock: { now: number },
  signed: string,
  paths = recoveryOptions(rig, clock).paths,
) {
  const before = rig.vm.sends();
  await rig.dispose();
  const options = {
    ...recoveryOptions(rig, clock),
    paths,
    sleep: async () => {},
  };
  const time = (value: number) => {
    clock.now = value;
    rig.vm.time(Math.floor(value / 1000));
  };
  const close = await recoverBatchBuyer(options);
  assert.equal(close?.step, WITHDRAW_STEPS.CLOSE_REQUESTED);
  assert.equal(close.settlement, null);
  const grace = rig.terms.expiresAt + rig.terms.withdrawDelaySeconds * 1000;
  time(grace - 1000);
  assert.equal((await recoverBatchBuyer(options))?.settlement, null);
  assert.equal(
    await rig.vm.balance(rig.terms.buyer),
    rig.before.buyer - 30000n,
  );
  assert.equal(rig.vm.sends(), before + 1);
  const waiting = await inspectBatchSession(options.paths);
  assert.equal(waiting?.snapshot.state, SESSION_STATES.CLOSING);
  assert.equal(waiting.snapshot.cumulativeAtomic, signed);
  assert.ok(
    close.retryAfterSeconds &&
      close.retryAfterSeconds >= rig.terms.withdrawDelaySeconds,
  );
  time(rig.terms.expiresAt + close.retryAfterSeconds * 1000);
  let settled = await recoverBatchBuyer(options);
  if (!settled?.settlement) settled = await recoverBatchBuyer(options);
  assert.equal(settled?.settlement?.chargedAtomic, '0');
  assert.equal(settled.settlement.refundedAtomic, '30000');
  assert.equal(await rig.vm.balance(rig.terms.buyer), rig.before.buyer);
  assert.equal(await rig.vm.balance(rig.terms.payTo), rig.before.seller);
  assert.equal(await rig.vm.balance(rig.terms.treasury), rig.before.treasury);
  assert.equal(rig.vm.sends(), before + 2);
  const closed = await inspectBatchSession(options.paths);
  assert.equal(closed?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(closed.snapshot.cumulativeAtomic, signed);
  assert.equal(closed.settlementRefundAtomic, '30000');
}
