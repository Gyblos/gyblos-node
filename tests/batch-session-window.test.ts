import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  createBatchBuyer,
  createBatchSeller,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  batchChannelResponse,
  matchBatchChannelResponse,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

async function setup(t: TestContext) {
  const rig = await sessionRig();
  await rig.dispose();
  const buyer = await createBatchBuyer({ ...rig.buyerOptions, maxInFlight: 2 });
  const seller = await createBatchSeller({
    ...rig.sellerOptions,
    maxInFlight: 2,
  });
  t.after(async () => {
    await buyer.dispose();
    await seller.dispose();
  });
  const peer = rig.terms.buyerNodeId;
  const snapshot = await seller.open(await buyer.open());
  const a = rig.request(1, '600');
  const b = rig.request(2, '400');
  await buyer.begin(a);
  await seller.reserve(a, peer);
  return { a, b, peer, buyer, seller, rig, snapshot };
}

void test('whole request window reserves both sides and commits in completion order', async (t) => {
  const { a, b, buyer, seller, peer, rig } = await setup(t);
  await assert.rejects(buyer.begin(rig.request(4, '401')), {
    code: SESSION_CODES.LIMIT,
  });
  await buyer.begin(b);
  await seller.reserve(b, peer);
  assert.equal(buyer.snapshot().reservedAtomic, '1000');
  assert.equal(seller.snapshot().reservedAtomic, '1000');
  await assert.rejects(buyer.begin(rig.request(3)), {
    code: SESSION_CODES.BUSY,
  });
  await assert.rejects(seller.close(), { code: SESSION_CODES.BUSY });
  const bill = await seller.finish(b.requestId, '80');
  await assert.rejects(seller.finish(a.requestId, '100'), {
    code: SESSION_CODES.BUSY,
  });
  const voucher = await buyer.approve(bill, '80');
  await seller.accept(bill, voucher, peer);
  await buyer.acknowledge(b.requestId);
  assert.equal(seller.snapshot().reservedAtomic, '600');
  const next = await seller.finish(a.requestId, '100');
  assert.equal(next.cumulativeAtomic, '180');
  await seller.accept(next, await buyer.approve(next, '100'), peer);
  await buyer.acknowledge(a.requestId);
  assert.equal(buyer.snapshot().reservedAtomic, '0');
  const closed = await seller.close();
  assert.equal(closed.chargedAtomic, '180');
  assert.equal(closed.refundedAtomic, '820');
});
void test('one cancelled hold leaves another intact and cannot be reused', async (t) => {
  const { a, b, buyer, seller, peer, snapshot } = await setup(t);
  await buyer.begin(b);
  await seller.reserve(b, peer);
  assert.equal(await seller.releaseUnbilled?.(b.requestId), true);
  await buyer.releaseDeclined?.(snapshot.channelId, b, true);
  assert.equal(buyer.snapshot().reservedAtomic, a.maxAtomic);
  assert.equal(seller.snapshot().reservedAtomic, a.maxAtomic);
  await assert.rejects(seller.reserve(b, peer), {
    code: SESSION_CODES.BINDING,
  });
  await assert.rejects(buyer.begin(b), { code: SESSION_CODES.BINDING });
});

void test('an approval binds the remaining reservation, legacy and mismatched snapshots refuse it', async (t) => {
  const { a, b, buyer, seller, peer } = await setup(t);
  await buyer.begin(b);
  await seller.reserve(b, peer);
  const bill = await seller.finish(b.requestId, '80');
  const voucher = await buyer.approve(bill, '80');
  await seller.accept(bill, voucher, peer);
  const request: BatchChannelRequest = {
    version: BATCH_CHANNEL.version,
    method: BATCH_METHODS.APPROVE,
    requestId: b.requestId,
    params: { bill, voucher },
  };
  const snapshot = seller.snapshot();
  await assert.rejects(batchChannelResponse(request, { snapshot }));
  const reply = await batchChannelResponse(request, { snapshot }, a.maxAtomic);
  await assert.rejects(matchBatchChannelResponse(reply, request));
  await assert.rejects(matchBatchChannelResponse(reply, request, '100'));
  const confirmed = await matchBatchChannelResponse(
    reply,
    request,
    buyer.snapshot().reservedAtomic,
  );
  assert.deepEqual(confirmed.result, { snapshot });
});

void test('restart fences unresolved reservations and refuses a different window', async (t) => {
  const { buyer, seller, rig, a, b, peer } = await setup(t);
  await buyer.dispose();
  await seller.dispose();
  await assert.rejects(createBatchBuyer(rig.buyerOptions), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  await assert.rejects(
    createBatchSeller({ ...rig.sellerOptions, maxInFlight: 3 }),
    { code: SESSION_CODES.UNAVAILABLE },
  );
  const resumed = await createBatchBuyer({
    ...rig.buyerOptions,
    maxInFlight: 2,
  });
  const owner = await createBatchSeller({
    ...rig.sellerOptions,
    maxInFlight: 2,
  });
  t.after(async () => {
    await resumed.dispose();
    await owner.dispose();
  });
  assert.equal(resumed.snapshot().reservedAtomic, a.maxAtomic);
  await assert.rejects(owner.reserve(b, peer), { code: SESSION_CODES.BUSY });
  await assert.rejects(resumed.begin(b), { code: SESSION_CODES.BUSY });
});

void test('whole request window never mixes block checkpoints or signs concurrent totals', async (t) => {
  const { buyer, seller, peer, a, b } = await setup(t);
  await assert.rejects(buyer.beginBlocks(b), { code: SESSION_CODES.BINDING });
  await assert.rejects(seller.reserveBlocks(b, peer), {
    code: SESSION_CODES.BINDING,
  });
  await buyer.begin(b);
  await seller.reserve(b, peer);
  const bill = await seller.finish(a.requestId, '10');
  const voucher = await buyer.approve(bill, '10');
  await assert.rejects(
    buyer.approve({ ...b, chargedAtomic: '10', cumulativeAtomic: '20' }, '10'),
    { code: SESSION_CODES.BUSY },
  );
  await seller.accept(bill, voucher, peer);
  await buyer.acknowledge(a.requestId);
  assert.equal(buyer.snapshot().reservedAtomic, b.maxAtomic);
});

void test('idle cannot retire an active window while approval is in transit', async (t) => {
  const { rig, seller, buyer, peer, b } = await setup(t);
  await buyer.begin(b);
  await seller.reserve(b, peer);
  const bill = await seller.finish(b.requestId, '120');
  const voucher = await buyer.approve(bill, '120');
  rig.time(rig.now() + 120000);
  assert.equal(await seller.tick(), undefined);
  await seller.accept(bill, voucher, peer);
  await buyer.acknowledge(b.requestId);
  assert.equal(seller.snapshot().reservedAtomic, '600');
});

void test('idle retains the last pending cumulative approval until resolved', async (t) => {
  const { rig, seller, buyer, peer, a } = await setup(t);
  const bill = await seller.finish(a.requestId, '120');
  const voucher = await buyer.approve(bill, '120');
  rig.time(rig.now() + 120000);
  assert.equal(await seller.tick(), undefined);
  await seller.accept(bill, voucher, peer);
  await buyer.acknowledge(a.requestId);
  assert.equal(seller.snapshot().cumulativeAtomic, '120');
});

void test('two confirmed zero outcomes release separately and restore the full budget', async (t) => {
  const { a, b, buyer, seller, peer, snapshot, rig } = await setup(t);
  await buyer.begin(b);
  await seller.reserve(b, peer);
  for (const request of [b, a]) {
    assert.equal(await seller.releaseUnbilled?.(request.requestId), true);
    await buyer.releaseDeclined?.(snapshot.channelId, request, true);
  }
  const next = rig.request(3, '1000');
  await buyer.begin(next);
  await seller.reserve(next, peer);
  assert.equal(buyer.snapshot().reservedAtomic, '1000');
  assert.equal(seller.snapshot().reservedAtomic, '1000');
});

void test('32 independent holds on one channel survive out-of-order completion and cancellation', async (t) => {
  const rig = await sessionRig();
  await rig.dispose();
  for (const maxInFlight of [0, 1.5, 501]) {
    await assert.rejects(
      createBatchBuyer({ ...rig.buyerOptions, maxInFlight }),
      { code: SESSION_CODES.LIMIT },
    );
    await assert.rejects(
      createBatchSeller({ ...rig.sellerOptions, maxInFlight }),
      { code: SESSION_CODES.LIMIT },
    );
  }
  const buyer = await createBatchBuyer({
    ...rig.buyerOptions,
    maxInFlight: 32,
  });
  const seller = await createBatchSeller({
    ...rig.sellerOptions,
    maxInFlight: 32,
  });
  t.after(async () => {
    await buyer.dispose();
    await seller.dispose();
  });
  const peer = rig.terms.buyerNodeId;
  const snapshot = await seller.open(await buyer.open());
  const requests = Array.from({ length: 32 }, (_, index) =>
    rig.request(index + 1, '30'),
  );
  for (const request of requests) {
    await buyer.begin(request);
    await seller.reserve(request, peer);
  }
  assert.equal(seller.snapshot().reservedAtomic, '960');
  await assert.rejects(buyer.begin(rig.request(33, '1')), {
    code: SESSION_CODES.BUSY,
  });
  for (const [i, request] of requests.reverse().entries()) {
    if (i % 4 === 0) {
      assert.equal(await seller.releaseUnbilled?.(request.requestId), true);
      await buyer.releaseDeclined?.(snapshot.channelId, request, true);
    } else {
      const bill = await seller.finish(request.requestId, '10');
      const voucher = await buyer.approve(bill, '10');
      await seller.accept(bill, voucher, peer);
      await buyer.acknowledge(request.requestId);
    }
    assert.equal(buyer.snapshot().reservedAtomic, String((31 - i) * 30));
    assert.equal(
      seller.snapshot().reservedAtomic,
      buyer.snapshot().reservedAtomic,
    );
  }
  assert.equal(buyer.snapshot().cumulativeAtomic, '240');
  assert.equal(seller.snapshot().cumulativeAtomic, '240');
});

void test('a proven renewal keeps the agreed reservation window', async (t) => {
  const { buyer, seller, rig, a, peer } = await setup(t);
  const bill = await seller.finish(a.requestId, '40');
  const voucher = await buyer.approve(bill, '40');
  await seller.accept(bill, voucher, peer);
  await buyer.acknowledge(a.requestId);
  const settlement = await seller.close();
  await buyer.reconcile(rig.sellerOptions.observe);
  await buyer.dispose();
  const terms = { ...rig.terms, expiresAt: rig.terms.expiresAt + 1 };
  await renewBatchSession({
    paths: rig.buyerOptions.paths,
    expectedChannelId: settlement.channelId,
    terms,
    now: rig.now,
    observe: rig.sellerOptions.observe,
  });
  const next = await createBatchBuyer({
    ...rig.buyerOptions,
    terms,
    maxInFlight: 2,
  });
  t.after(() => next.dispose());
  assert.equal(next.snapshot().channelId, '');
});

void test('release cannot race the remaining balance in an outstanding approval', async (t) => {
  const { buyer, seller, peer, a, b, snapshot } = await setup(t);
  await buyer.begin(b);
  await seller.reserve(b, peer);
  const bill = await seller.finish(b.requestId, '50');
  const voucher = await buyer.approve(bill, '50');
  await assert.rejects(seller.releaseUnbilled!(a.requestId), {
    code: SESSION_CODES.BUSY,
  });
  await assert.rejects(buyer.releaseDeclined!(snapshot.channelId, a, true), {
    code: SESSION_CODES.BUSY,
  });
  await seller.accept(bill, voucher, peer);
  await buyer.acknowledge(b.requestId);
  assert.equal(await seller.releaseUnbilled?.(a.requestId), true);
  await buyer.releaseDeclined?.(snapshot.channelId, a, true);
  assert.equal(buyer.snapshot().reservedAtomic, '0');
  assert.equal(buyer.snapshot().cumulativeAtomic, '50');
});
