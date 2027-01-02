import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  BATCH_QUESTION_STATE,
  createBatchBuyer,
  createBatchSeller,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';
import { blockIntent } from './support/session-block-intent';

for (const refill of [false, true])
  void test(
    'F05 reverse drain retains the most recent signed receipt and compacts completed work, refill=' +
      String(refill),
    async (t) => {
      const f = await sessionRig({ maxInFlight: 4, depositAtomic: '10000' });
      let buyer = f.buyer;
      let seller = f.seller();
      const { keepWhole } = BATCH_QUESTION_STATE;
      const { maxRequests } = BATCH_SESSION_DEFAULTS;
      t.after(async () => {
        Object.assign(BATCH_QUESTION_STATE, { keepWhole });
        Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests });
        await buyer.dispose();
        await seller.dispose();
      });
      Object.assign(BATCH_QUESTION_STATE, { keepWhole: 2 });
      Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests: 4 });
      const peer = f.terms.buyerNodeId;
      const { channelId } = await seller.open(
        await buyer.open(undefined, true),
      );
      async function reserve(index: number) {
        const row = f.request(index, '100');
        await buyer.beginBlocks(row);
        await seller.reserveBlocks(row, peer);
      }
      for (const index of [1, 2, 3, 4]) await reserve(index);
      for (const index of [3, 2, 1]) {
        const intent = blockIntent(
          f.request(index, '100'),
          0,
          '10',
          true,
          String((3 - index) * 10),
        );
        await seller.checkpoint(intent);
        const voucher = await buyer.approveBlock(intent, '10');
        await seller.acceptBlock(intent, voucher, peer);
        await buyer.acknowledgeBlock(intent);
      }
      if (refill) await reserve(5);
      const latest = blockIntent(f.request(1, '100'), 0, '10', true, '20');
      assert.deepEqual(
        buyer.acceptedBill?.(latest.bill.requestId),
        latest.bill,
      );
      assert.equal(buyer.acceptedBill?.(f.request(3).requestId), undefined);
      await buyer.dispose();
      await seller.dispose();
      buyer = await createBatchBuyer(f.buyerOptions);
      seller = await createBatchSeller(f.sellerOptions);
      await buyer.acknowledgeBlock(latest);
      await assert.rejects(buyer.beginBlocks(f.request(3, '100')), {
        code: SESSION_CODES.BUSY,
      });
      for (const index of refill ? [4, 5] : [4]) {
        const row = f.request(index, '100');
        assert.ok(await seller.releaseUnbilled?.(row.requestId));
        await buyer.releaseDeclined?.(channelId, row, true);
      }
      await assert.rejects(buyer.beginBlocks(f.request(3, '100')), {
        code: SESSION_CODES.BINDING,
      });
      assert.deepEqual(buyer.snapshot(), seller.snapshot());
      assert.equal(buyer.snapshot().reservedAtomic, '0');
      const result = await seller.close();
      assert.equal(result.chargedAtomic, '30');
      assert.equal(result.refundedAtomic, '9970');
    },
  );

void test('F05 an amount outside the compact row range stays whole while the window drains', async (t) => {
  const { keepWhole, maxCharge } = BATCH_QUESTION_STATE;
  const amount = BigInt(maxCharge) + 1n;
  const f = await sessionRig({
    maxInFlight: 2,
    depositAtomic: String(amount + 100n),
  });
  t.after(f.dispose);
  t.after(() => {
    Object.assign(BATCH_QUESTION_STATE, { keepWhole });
  });
  Object.assign(BATCH_QUESTION_STATE, { keepWhole: 1 });
  const seller = f.seller();
  const buyer = f.buyer;
  const peer = f.terms.buyerNodeId;
  await seller.open(await buyer.open(undefined, true));
  const first = f.request(1, String(amount));
  const last = f.request(2, '100');
  for (const row of [first, last]) {
    await buyer.beginBlocks(row);
    await seller.reserveBlocks(row, peer);
  }
  const original = blockIntent(first, 0, String(amount), true);
  for (const intent of [
    original,
    blockIntent(last, 0, '10', true, String(amount)),
  ]) {
    await seller.checkpoint(intent);
    const voucher = await buyer.approveBlock(intent, intent.bill.chargedAtomic);
    await seller.acceptBlock(intent, voucher, peer);
    await buyer.acknowledgeBlock(intent);
  }
  assert.deepEqual(buyer.acceptedBill?.(first.requestId), original.bill);
  assert.equal((await seller.close()).refundedAtomic, '90');
});

void test('F05 repeated public reads neither copy a full window nor leak mutable state', async (t) => {
  const f = await sessionRig({ maxInFlight: 4, depositAtomic: '1000' });
  t.after(f.dispose);
  const seller = f.seller();
  const buyer = f.buyer;
  const peer = f.terms.buyerNodeId;
  await seller.open(await buyer.open(undefined, true));
  const request = f.request(1, '100');
  const intent = blockIntent(request, 0, '10', true);
  for (const side of [buyer, seller])
    assert.equal(side.snapshot().reservedAtomic, '0');
  await buyer.beginBlocks(request);
  await seller.reserveBlocks(request, peer);
  for (const side of [buyer, seller])
    assert.equal(side.snapshot().reservedAtomic, '100');
  await seller.checkpoint(intent);
  const voucher = await buyer.approveBlock(intent, '10');
  await seller.acceptBlock(intent, voucher, peer);
  await buyer.acknowledgeBlock(intent);
  const cloned = t.mock.method(globalThis, 'structuredClone');
  for (let i = 0; i < 4; i++) {
    for (const side of [buyer, seller]) {
      const state = side.snapshot();
      assert.equal(state.reservedAtomic, '0');
      assert.equal(state.cumulativeAtomic, '10');
      state.cumulativeAtomic = '999';
    }
    assert.equal(buyer.usesBlocks?.(), true);
    assert.equal(buyer.depositAtomic?.(), '1000');
    const accepted = buyer.acceptedBill?.(request.requestId);
    assert.ok(accepted);
    assert.deepEqual(accepted, intent.bill);
    accepted.chargedAtomic = '999';
  }
  const copies = cloned.mock.calls.filter(
    ({ arguments: [source] }) =>
      typeof source === 'object' &&
      source !== null &&
      Object.hasOwn(source, 'requests'),
  );
  assert.equal(copies.length, 0);
});
