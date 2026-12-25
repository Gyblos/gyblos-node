import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  BATCH_QUESTION_STATE,
  createBatchBuyer,
  createBatchSeller,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

const MINUTE = 60_000;
const ASKED = 24;
const CHARGE = '5';
const HELD = 8;
const KEPT = { keepWhole: 2, maxRows: 4 };
const steady = (offset: number) => () => offset;
const jump = (before: number, after: number) => (index: number) =>
  index <= ASKED / 2 ? before : after;

const CLOCKS = [
  ['a buyer clock ahead', steady(20 * MINUTE), steady(0)],
  ['a buyer clock behind', steady(-20 * MINUTE), steady(0)],
  ['a seller clock ahead', steady(0), steady(20 * MINUTE)],
  ['a seller clock behind', steady(0), steady(-20 * MINUTE)],
  ['a buyer clock that jumps back', jump(0, -30 * MINUTE), steady(0)],
  ['a seller clock that jumps back', steady(0), jump(0, -30 * MINUTE)],
  ['both clocks jumping back', jump(0, -30 * MINUTE), jump(5, -9 * MINUTE)],
] as const;

for (const [title, buyerClock, sellerClock] of CLOCKS)
  void test(`${title} changes nothing that the journals keep`, async (t) => {
    const { maxRequests } = BATCH_SESSION_DEFAULTS;
    const { keepWhole, maxRows } = BATCH_QUESTION_STATE;
    Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests: HELD });
    Object.assign(BATCH_QUESTION_STATE, KEPT);
    t.after(() => {
      Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests });
      Object.assign(BATCH_QUESTION_STATE, { keepWhole, maxRows });
    });
    const rig = await sessionRig({ productionIdleWindows: true });
    const opening = await rig.buyer.open();
    await rig.dispose();
    let index = 1;
    const buyer = await createBatchBuyer({
      ...rig.buyerOptions,
      awaited: () => [],
      now: () => rig.now() + buyerClock(index),
    });
    const seller = await createBatchSeller({
      ...rig.sellerOptions,
      now: () => rig.now() + sellerClock(index),
    });
    t.after(async () => {
      await buyer.dispose();
      await seller.dispose();
    });
    await seller.open(opening);
    await buyer.open();
    const { buyerNodeId } = rig.terms;
    for (; index <= ASKED; index++) {
      rig.time(rig.now() + 1000);
      const request = rig.request(index);
      await buyer.begin(request);
      await seller.reserve(request, buyerNodeId);
      const bill = await seller.finish(request.requestId, CHARGE);
      const voucher = await buyer.approve(bill, CHARGE);
      await seller.accept(bill, voucher, buyerNodeId);
      await buyer.acknowledge(request.requestId);
      await seller.tick();
    }
    index = ASKED;
    const total = String(ASKED * Number(CHARGE));
    for (const { paths } of [rig.buyerOptions, rig.sellerOptions]) {
      const stored = await inspectBatchSession(paths);
      assert.equal(stored?.snapshot.cumulativeAtomic, total);
      assert.equal(stored?.snapshot.state, SESSION_STATES.OPEN);
    }
    const oldest = ASKED - KEPT.keepWhole - KEPT.maxRows + 1;
    for (let asked = oldest; asked <= ASKED; asked++) {
      const repeated = rig.request(asked);
      await assert.rejects(buyer.begin(repeated), {
        code: SESSION_CODES.BINDING,
      });
      await assert.rejects(seller.reserve(repeated, buyerNodeId), {
        code: SESSION_CODES.BINDING,
      });
    }
    assert.equal((await seller.close()).chargedAtomic, total);
  });
