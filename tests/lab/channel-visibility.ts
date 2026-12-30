import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import {
  OPENING_STATUS,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { batchPrepareFixture } from '../support/batch-prepare';

async function visibility(t: TestContext, delayMs: number) {
  let sentAt: number | undefined;
  let observedAt: number | undefined;
  let polls = 0;
  let checkedAfterWindow = false;
  const visible = () => {
    polls++;
    if (sentAt === undefined || performance.now() - sentAt < delayMs)
      return false;
    observedAt ??= performance.now();
    return true;
  };
  const f = await batchPrepareFixture(async () => {
    if (
      sentAt !== undefined &&
      performance.now() - sentAt >= BATCH_SESSION_DEFAULTS.openingConfirmMs &&
      observedAt === undefined
    ) {
      const state = await inspectBatchSession(f.rig.sellerOptions.paths);
      assert.ok(state?.snapshot.channelId);
      assert.ok(!state.released);
      assert.equal(f.offers.generations(), 0);
      assert.equal(f.pendingOpening(), true);
      checkedAfterWindow = true;
    }
    return visible() ? OPENING_STATUS.PRESENT : OPENING_STATUS.UNKNOWN;
  });
  try {
    const { rig } = f;
    const facilitator = rig.sellerOptions.facilitator;
    rig.sellerOptions.observeOpening = async () => visible();
    rig.sellerOptions.facilitator = async (pending, channel) => {
      const sdk = await facilitator(pending, channel);
      return {
        ...sdk,
        settle: async (payment, terms) => {
          if (payment.payload.type !== 'deposit')
            return sdk.settle(payment, terms);
          const id = rig.buyer.snapshot().channelId;
          assert.ok(id);
          await pending.set('synthetic-sent-' + id, 'submitted');
          await sdk.settle(payment, terms);
          sentAt = performance.now();
          throw new Error('Synthetic deposit response lost');
        },
      };
    };
    await rig.restart();
    const seller = createSellerBatchSession({
      session: rig.seller(),
      terms: rig.terms,
      offers: () => [f.offers.live],
      now: rig.now,
    });
    let first: string | undefined;
    let opens = 0;
    f.intercept(async (...args) => {
      const [request] = args;
      if (request.method === BATCH_METHODS.OPEN) {
        first ??= request.params.payload;
        assert.ok(request.params.payload === first);
        opens++;
        const result = await seller.exchange(...args);
        if (opens === 1) throw new BatchChannelError(SESSION_CODES.UNAVAILABLE);
        return result;
      }
      if (request.method === BATCH_METHODS.EXECUTE)
        assert.ok(observedAt !== undefined);
      return seller.exchange(...args);
    });
    const quote = await f.offers.quote(1);
    const started = performance.now();
    const result = await f.buyer.execute(quote, f.offers.input, t.signal);
    const elapsed = performance.now() - started;
    assert.equal(result.text, 'ok!');
    assert.ok(sentAt !== undefined && observedAt !== undefined);
    assert.ok(observedAt - sentAt >= delayMs);
    assert.ok(elapsed < BATCH_SESSION_DEFAULTS.maxOpeningConfirmMs);
    assert.equal(opens, 2);
    assert.equal(f.pendingOpening(), false);
    assert.equal(f.offers.generations(), 1);
    assert.deepEqual(rig.calls, ['deposit']);
    assert.equal(
      rig.buyer.snapshot().channelId,
      rig.seller().snapshot().channelId,
    );
    if (delayMs > BATCH_SESSION_DEFAULTS.openingConfirmMs)
      assert.ok(checkedAfterWindow);
    const before = rig.buyer.snapshot().cumulativeAtomic;
    assert.ok(BigInt(before) > 0n);
    const next = await f.offers.quote(2);
    const reuse = performance.now();
    assert.equal(
      (await f.buyer.execute(next, f.offers.input, t.signal)).text,
      'ok!',
    );
    const warm = performance.now() - reuse;
    assert.equal(f.offers.generations(), 2);
    assert.deepEqual(rig.calls, ['deposit']);
    assert.equal(
      rig.buyer.snapshot().cumulativeAtomic,
      String(BigInt(before) * 2n),
    );
    const settlement = await f.buyer.close();
    assert.equal(settlement.chargedAtomic, String(BigInt(before) * 2n));
    assert.ok(settlement.refundedAtomic !== null);
    assert.equal(
      BigInt(settlement.chargedAtomic) + BigInt(settlement.refundedAtomic),
      BigInt(rig.terms.depositAtomic),
    );
    t.diagnostic(
      JSON.stringify({
        delayMs,
        polls,
        observedMs: Math.round(observedAt - sentAt),
        coldMs: Math.round(elapsed),
        warmMs: Math.round(warm),
      }),
    );
  } finally {
    await f.close();
  }
}
void test(
  'R05 recover one signed opening after both deposit and OPEN responses are lost',
  { timeout: 150000 },
  async (t) => {
    const outcomes = await Promise.allSettled(
      [0, 5000, 29500, 32500].map((ms) => visibility(t, ms)),
    );
    for (const outcome of outcomes)
      if (outcome.status === 'rejected') throw outcome.reason;
  },
);
