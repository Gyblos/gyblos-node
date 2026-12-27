import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';
import { blockIntent } from './support/session-block-intent';

type Rig = Awaited<ReturnType<typeof sessionRig>>;
type Request = ReturnType<Rig['request']>;

const reserve = (rig: Rig, request: Request, blocks: boolean) =>
  blocks
    ? rig.seller().reserveBlocks(request, rig.terms.buyerNodeId)
    : rig.seller().reserve(request, rig.terms.buyerNodeId);
const begin = (rig: Rig, request: Request, blocks: boolean) =>
  blocks ? rig.buyer.beginBlocks(request) : rig.buyer.begin(request);

async function answered(rig: Rig, request: Request, charged: string) {
  await rig.buyer.begin(request);
  await rig.seller().reserve(request, rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(request.requestId, charged);
  const voucher = await rig.buyer.approve(bill, charged);
  await rig.seller().accept(bill, voucher, rig.terms.buyerNodeId);
  await rig.buyer.acknowledge(request.requestId);
}

for (const blocks of [false, true])
  for (const restarted of [false, true])
    void test(`a request with nothing signed gives way to the buyer's next one (blocks: ${blocks}, seller restarted: ${restarted})`, async (t) => {
      const rig = await sessionRig();
      t.after(rig.dispose);
      await rig.open();
      await answered(rig, rig.request(1), '10');
      const stopped = rig.request(2);
      await begin(rig, stopped, blocks);
      await reserve(rig, stopped, blocks);
      if (blocks) {
        await rig
          .seller()
          .checkpoint(blockIntent(stopped, 0, '20', false, '10'));
        await rig.seller().releaseBlocks(stopped.requestId);
      } else if (!restarted) await rig.seller().finish(stopped.requestId, '0');
      if (restarted) await rig.restart();
      const { channelId } = rig.seller().snapshot();
      assert.equal(await rig.buyer.releaseAbandoned?.(async () => true), true);
      await answered(rig, rig.request(3), '30');
      assert.equal(rig.seller().snapshot().channelId, channelId);
      for (const side of [rig.buyer, rig.seller()]) {
        assert.equal(side.snapshot().cumulativeAtomic, '40');
        assert.equal(side.snapshot().reservedAtomic, '0');
      }
      assert.deepEqual(rig.calls, ['deposit']);
      await assert.rejects(reserve(rig, stopped, blocks), {
        code: SESSION_CODES.BINDING,
      });
    });

void test('a finished answer the buyer never approved gives way and can no longer be charged', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  const stopped = rig.request(1);
  await rig.buyer.begin(stopped);
  await rig.seller().reserve(stopped, rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(stopped.requestId, '50');
  assert.equal(await rig.buyer.releaseAbandoned?.(async () => true), true);
  await answered(rig, rig.request(2), '30');
  assert.equal(rig.seller().snapshot().cumulativeAtomic, '30');
  assert.equal(rig.buyer.snapshot().cumulativeAtomic, '30');
  await assert.rejects(rig.buyer.approve(bill, '50'), {
    code: SESSION_CODES.UNVERIFIED,
  });
});

void test('a buyer that approved an answer cannot start another before the seller has that approval', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  const request = rig.request(1);
  await rig.buyer.begin(request);
  await rig.seller().reserve(request, rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(request.requestId, '50');
  await rig.buyer.approve(bill, '50');
  assert.equal(await rig.buyer.releaseAbandoned?.(async () => true), false);
  await assert.rejects(rig.buyer.begin(rig.request(2)), {
    code: SESSION_CODES.BUSY,
  });
  const recovered = await rig.buyer.recoverApproval();
  assert.ok(recovered);
  await rig
    .seller()
    .accept(recovered.bill, recovered.voucher, rig.terms.buyerNodeId);
  assert.equal(rig.seller().snapshot().cumulativeAtomic, '50');
});

void test('a repeated request never replaces itself', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  const request = rig.request(1);
  await rig.buyer.begin(request);
  await reserve(rig, request, false);
  await assert.rejects(reserve(rig, request, false), {
    code: SESSION_CODES.BINDING,
  });
  const bill = await rig.seller().finish(request.requestId, '50');
  const voucher = await rig.buyer.approve(bill, '50');
  await rig.seller().accept(bill, voucher, rig.terms.buyerNodeId);
  assert.equal(rig.seller().snapshot().cumulativeAtomic, '50');
});

function limitedTo(t: TestContext, limit: number) {
  const { maxChannelRequests } = BATCH_SESSION_DEFAULTS;
  Object.assign(BATCH_SESSION_DEFAULTS, { maxChannelRequests: limit });
  t.after(() => Object.assign(BATCH_SESSION_DEFAULTS, { maxChannelRequests }));
}

void test('requests that gave way still count toward the channel request limit', async (t) => {
  const limit = BATCH_SESSION_DEFAULTS.maxRequests + 5;
  limitedTo(t, limit);
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  for (let index = 1; index <= limit; index++) {
    const request = rig.request(index);
    await reserve(rig, request, false);
    await rig.seller().finish(request.requestId, '0');
  }
  await assert.rejects(reserve(rig, rig.request(limit + 1), false), {
    code: SESSION_CODES.LIMIT,
  });
});

for (const blocks of [false, true])
  void test(`the buyer counts a stopped request toward the limit as its seller does (blocks: ${blocks})`, async (t) => {
    limitedTo(t, 2);
    const rig = await sessionRig();
    t.after(rig.dispose);
    await rig.open();
    const stopped = rig.request(1);
    await begin(rig, stopped, blocks);
    await reserve(rig, stopped, blocks);
    if (blocks) await rig.seller().releaseBlocks(stopped.requestId);
    else await rig.seller().finish(stopped.requestId, '0');
    assert.equal(await rig.buyer.releaseAbandoned?.(async () => true), true);
    await answered(rig, rig.request(2), '30');
    for (const { paths } of [rig.buyerOptions, rig.sellerOptions]) {
      const stored = await inspectBatchSession(paths);
      assert.equal(stored?.requestLimitReached, true);
    }
  });

for (const blocks of [false, true])
  void test(`a request whose answer is still being generated keeps its place (blocks: ${blocks})`, async (t) => {
    const rig = await sessionRig();
    t.after(rig.dispose);
    await rig.open();
    await reserve(rig, rig.request(1), blocks);
    await assert.rejects(reserve(rig, rig.request(2), blocks), {
      code: SESSION_CODES.BUSY,
    });
  });
