import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  acceptBatch,
  acknowledgeBatch,
  approveBatch,
  batchRequest,
  beginBatch,
  finishBatch,
  makeBatch,
  parseBatch,
  reserveBatch,
  type BatchCharge,
  type BatchLine,
} from '@gyblos/gateway/merchant-batch';
import { createBatchBuyer } from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

function line(index: number, maxAtomic = '100'): BatchLine {
  return {
    requestId: '00000000-0000-4000-8000-' + String(index).padStart(12, '0'),
    requestDigest: index.toString(16).padStart(64, '0'),
    maxAtomic,
  };
}
function charge(index: number, chargedAtomic: string): BatchCharge {
  return { requestId: line(index).requestId, chargedAtomic };
}
const snapshot = {
  channelId: '1'.repeat(32),
  state: SESSION_STATES.OPEN,
  cumulativeAtomic: '7',
  reservedAtomic: '0',
  expiresAt: 1_900_000_000_000,
};
const pair = [line(1), line(2)];
const charges = [charge(1, '30'), charge(2, '90')];
const moved = [charge(1, '90'), charge(2, '30')];

async function pending(t: TestContext, lines = pair) {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  const peer = rig.terms.buyerNodeId;
  const manifest = makeBatch(rig.buyer.snapshot(), lines);
  await beginBatch(rig.buyer, manifest);
  await reserveBatch(rig.seller(), manifest, peer);
  return { rig, manifest, peer };
}

void test('merchant batch v1 binds sorted opaque request IDs, caps, base and channel to a native request', () => {
  const manifest = makeBatch(snapshot, [line(2), line(1)]);
  assert.deepEqual(manifest, {
    channelId: snapshot.channelId,
    baseAtomic: '7',
    lines: pair,
  });
  const request = batchRequest(manifest);
  assert.deepEqual(request, {
    requestId: '68f97f8da182374701f823bb757ffcd2',
    requestDigest:
      '68f97f8da182374701f823bb757ffcd2904c25d1fe6d126666bb11627d942055',
    maxAtomic: '200',
  });
  assert.deepEqual(
    batchRequest({ ...manifest, lines: [line(2), line(1)] }),
    request,
  );
  for (const change of [
    { baseAtomic: '6' },
    { lines: [line(1, '99'), line(2)] },
    { lines: [{ ...line(1), requestDigest: line(3).requestDigest }, line(2)] },
    { lines: [line(1), line(3)] },
  ])
    assert.notEqual(
      batchRequest({ ...manifest, ...change }).requestId,
      request.requestId,
    );
});

void test('merchant batches reject malformed or oversubscribed manifests before any channel operation', () => {
  const manifest = makeBatch(snapshot, pair);
  for (const bad of [
    { lines: [] },
    { lines: Array.from({ length: 201 }, (_, i) => line(i)) },
    { lines: [line(1), line(1, '2')] },
    { lines: [line(1, '0')] },
    { lines: [line(1, '02')] },
    { lines: [line(1, '-1')] },
    { lines: [line(1, '18446744073709551615'), line(2)] },
    { lines: [{ ...line(1), requestId: 'bad' }] },
    { lines: [{ ...line(1), requestDigest: 'f'.repeat(63) }] },
    { lines: [{ ...line(1), extra: true }] },
    { baseAtomic: '-1' },
    { baseAtomic: '18446744073709551615' },
    { channelId: 'bad' },
    { unknown: 1 },
  ])
    assert.throws(() => parseBatch({ ...manifest, ...bad }));
  assert.throws(() =>
    makeBatch({ ...snapshot, state: SESSION_STATES.CLOSED }, pair),
  );
  assert.throws(() => makeBatch({ ...snapshot, reservedAtomic: '1' }, pair));
});

void test('200 out-of-order merchant results share one reservation and one cumulative approval on a reusable channel', async (t) => {
  const lines = Array.from({ length: 200 }, (_, i) => line(i, '4'));
  const { rig, manifest, peer } = await pending(t, lines);
  assert.equal(rig.buyer.snapshot().reservedAtomic, '800');
  assert.equal(rig.seller().snapshot().reservedAtomic, '800');
  const results = lines.map(({ requestId }) => ({
    requestId,
    chargedAtomic: '3',
  }));
  const invoice = await finishBatch(
    rig.seller(),
    manifest,
    [...results].reverse(),
  );
  assert.equal(invoice.bill.chargedAtomic, '600');
  const approval = await approveBatch(rig.buyer, manifest, results, invoice);
  assert.equal(approval.voucher.maxClaimableAmount, '600');
  const ack = await acceptBatch(
    rig.seller(),
    manifest,
    invoice,
    approval,
    peer,
  );
  await acknowledgeBatch(rig.buyer, manifest, approval, ack);
  assert.equal(rig.seller().snapshot().reservedAtomic, '0');
  assert.equal(rig.buyer.snapshot().cumulativeAtomic, '600');
  await rig.serve(99, '45');
  const next = makeBatch(rig.buyer.snapshot(), [line(301), line(302)]);
  const nextCharges = [charge(301, '30'), charge(302, '90')];
  await beginBatch(rig.buyer, next);
  await reserveBatch(rig.seller(), next, peer);
  const second = await finishBatch(rig.seller(), next, nextCharges);
  const signed = await approveBatch(rig.buyer, next, nextCharges, second);
  const accepted = await acceptBatch(rig.seller(), next, second, signed, peer);
  await acknowledgeBatch(rig.buyer, next, signed, accepted);
  assert.equal(accepted.cumulativeAtomic, '765');
  assert.deepEqual(rig.calls, ['deposit']);
  const settled = await rig.seller().close();
  assert.equal(settled.chargedAtomic, '765');
  assert.equal(settled.refundedAtomic, '235');
  assert.deepEqual(rig.calls, ['deposit', 'refund']);
});

void test('merchant batch rejects incorrect line attribution, malformed amounts and caps without a signature', async (t) => {
  const { rig, manifest, peer } = await pending(t);
  for (const bad of [
    [charge(1, '0')],
    [charge(1, '0'), charge(1, '0')],
    [charge(1, '101'), charge(2, '0')],
    [charge(1, '-1'), charge(2, '0')],
    [charge(1, '03'), charge(2, '0')],
    [charge(1, '30'), charge(3, '90')],
  ])
    await assert.rejects(finishBatch(rig.seller(), manifest, bad));
  const invoice = await finishBatch(rig.seller(), manifest, charges);
  for (const bad of [
    { ...invoice, charges: moved },
    { ...invoice, charges: [charge(1, '30')] },
    { ...invoice, bill: { ...invoice.bill, cumulativeAtomic: '121' } },
    { ...invoice, bill: { ...invoice.bill, maxAtomic: '201' } },
    {
      ...invoice,
      bill: { ...invoice.bill, requestDigest: line(3).requestDigest },
    },
  ])
    await assert.rejects(approveBatch(rig.buyer, manifest, charges, bad));
  await assert.rejects(approveBatch(rig.buyer, manifest, moved, invoice));
  assert.equal(rig.buyer.snapshot().cumulativeAtomic, '0');
  assert.equal(await rig.buyer.recoverApproval(), undefined);
  const approval = await approveBatch(rig.buyer, manifest, charges, invoice);
  await assert.rejects(
    acceptBatch(
      rig.seller(),
      manifest,
      invoice,
      approval,
      rig.terms.sellerNodeId,
    ),
  );
  await assert.rejects(
    acceptBatch(
      rig.seller(),
      manifest,
      invoice,
      { ...approval, charges: moved },
      peer,
    ),
  );
  assert.equal(rig.seller().snapshot().cumulativeAtomic, '0');
});

void test('a lost merchant acknowledgement recovers on both peers without replaying inference or increasing the approval', async (t) => {
  const { rig, manifest, peer } = await pending(t);
  const invoice = await finishBatch(rig.seller(), manifest, charges);
  const signed = await approveBatch(rig.buyer, manifest, charges, invoice);
  const first = await acceptBatch(
    rig.seller(),
    manifest,
    invoice,
    signed,
    peer,
  );
  await rig.buyer.dispose();
  await rig.restart();
  const buyer = await createBatchBuyer(rig.buyerOptions);
  t.after(() => buyer.dispose());
  const recovered = await approveBatch(buyer, manifest, charges, invoice);
  assert.deepEqual(recovered, signed);
  const ack = await acceptBatch(
    rig.seller(),
    manifest,
    invoice,
    recovered,
    peer,
  );
  assert.deepEqual(ack, first);
  for (const bad of [
    { requestId: line(1).requestId },
    { reservedAtomic: '1' },
    { cumulativeAtomic: '0' },
    { channelId: snapshot.channelId },
    { state: SESSION_STATES.CLOSED },
    { expiresAt: 1 },
  ]) {
    await assert.rejects(
      acknowledgeBatch(buyer, manifest, recovered, { ...ack, ...bad }),
    );
  }
  assert.ok(await buyer.recoverApproval());
  await assert.rejects(
    beginBatch(buyer, makeBatch(buyer.snapshot(), [line(3)])),
    { code: SESSION_CODES.BUSY },
  );
  await acknowledgeBatch(buyer, manifest, recovered, ack);
  await acknowledgeBatch(buyer, manifest, recovered, ack);
  assert.equal(await buyer.recoverApproval(), undefined);
  assert.equal((await rig.seller().close()).chargedAtomic, '120');
});

void test('merchant reservations enforce the native channel, the current cumulative base and available deposit', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  const peer = rig.terms.buyerNodeId;
  const manifest = makeBatch(rig.buyer.snapshot(), pair);
  for (const bad of [
    { ...manifest, channelId: snapshot.channelId },
    { ...manifest, baseAtomic: '1' },
    { ...manifest, lines: [line(1, '1001')] },
  ]) {
    await assert.rejects(beginBatch(rig.buyer, bad));
    await assert.rejects(reserveBatch(rig.seller(), bad, peer));
  }
  assert.equal(rig.seller().snapshot().reservedAtomic, '0');
  assert.equal(rig.buyer.snapshot().reservedAtomic, '0');
  await beginBatch(rig.buyer, manifest);
  await reserveBatch(rig.seller(), manifest, peer);
  await assert.rejects(beginBatch(rig.buyer, manifest));
  await assert.rejects(reserveBatch(rig.seller(), manifest, peer));
  assert.equal(rig.seller().snapshot().reservedAtomic, '200');
});

void test('merchant batch recovers an already durable seller bill without finishing the same work twice', async (t) => {
  const { rig, manifest } = await pending(t);
  const original = await finishBatch(rig.seller(), manifest, charges);
  await rig.restart();
  const seller = rig.seller();
  const finish = t.mock.method(seller, 'finish');
  await assert.rejects(
    finishBatch(seller, manifest, [charge(1, '29'), charge(2, '90')]),
    { code: SESSION_CODES.UNVERIFIED },
  );
  assert.deepEqual(await finishBatch(seller, manifest, charges), original);
  assert.equal(finish.mock.callCount(), 0);
  const approval = await approveBatch(rig.buyer, manifest, charges, original);
  const ack = await acceptBatch(
    seller,
    manifest,
    original,
    approval,
    rig.terms.buyerNodeId,
  );
  await acknowledgeBatch(rig.buyer, manifest, approval, ack);
  assert.equal((await seller.close()).chargedAtomic, '120');
});

void test('an all-zero merchant batch binds its acknowledgement even when the previous voucher has the same total', async (t) => {
  const { rig, manifest, peer } = await pending(t);
  const empty = [charge(1, '0'), charge(2, '0')];
  const bill = await finishBatch(rig.seller(), manifest, empty);
  const approval = await approveBatch(rig.buyer, manifest, empty, bill);
  await assert.rejects(
    acknowledgeBatch(rig.buyer, manifest, approval, rig.seller().snapshot()),
  );
  const ack = await acceptBatch(rig.seller(), manifest, bill, approval, peer);
  await acknowledgeBatch(rig.buyer, manifest, approval, ack);
  assert.equal(rig.seller().snapshot().cumulativeAtomic, '0');
  assert.equal(rig.seller().snapshot().reservedAtomic, '0');
  assert.equal((await rig.seller().close()).refundedAtomic, '1000');
});
