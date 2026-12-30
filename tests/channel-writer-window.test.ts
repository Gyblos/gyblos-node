import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { createBatchBuyer } from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';
import { blockIntent } from './support/session-block-intent';

const limit = BATCH_SESSION_DEFAULTS.maxPendingOperations;

function busy(result: PromiseSettledResult<unknown>) {
  assert.equal(result.status, 'rejected');
  assert.ok(result.reason instanceof PaymentSessionError);
  assert.equal(result.reason.code, SESSION_CODES.BUSY);
}

function ordinaryWork(f: Awaited<ReturnType<typeof sessionRig>>) {
  const id = f.request(limit + 2).requestId;
  return Promise.allSettled(
    Array.from({ length: limit + 1 }, () => [
      f.buyer.recoverBlockApproval(),
      f.seller().releaseBlocks(id),
    ]).flat(),
  );
}

function ordinaryLimit(results: PromiseSettledResult<unknown>[]) {
  for (const row of results.slice(0, limit * 2))
    assert.equal(row.status, 'fulfilled');
  for (const row of results.slice(limit * 2)) busy(row);
}

void test('C03 concurrent window reserves every offered slot before the first confirmation and bounds the next writer', async (t) => {
  const width = limit + 1;
  const f = await sessionRig({ maxInFlight: width });
  t.after(f.dispose);
  const { buyer } = f;
  const seller = f.seller();
  const peer = f.terms.buyerNodeId;
  await seller.open(await buyer.open(undefined, true));
  const rows = Array.from({ length: width }, (_, i) => f.request(i + 1, '10'));
  const first = rows[0]!;
  const holds = Promise.allSettled(
    [...rows, first].flatMap((row) => [
      buyer.beginBlocks(row),
      seller.reserveBlocks(row, peer),
    ]),
  );
  assert.equal(buyer.snapshot().reservedAtomic, '0');
  assert.equal(seller.snapshot().reservedAtomic, '0');
  const [results, ordinary] = await Promise.all([holds, ordinaryWork(f)]);
  const admitted = results.slice(0, width * 2);
  assert.equal(
    admitted.filter((result) => result.status === 'fulfilled').length,
    width * 2,
  );
  for (const row of results.slice(width * 2)) busy(row);
  ordinaryLimit(ordinary);
  for (const side of [buyer, seller]) {
    assert.equal(side.snapshot().reservedAtomic, String(width * 10));
    assert.equal(side.snapshot().cumulativeAtomic, '0');
  }
  assert.equal((await buyer.beginBlocks(first)).fresh, false);
  assert.equal((await seller.reserveBlocks(first, peer)).fresh, false);
  const intent = blockIntent(first, 0, '5', true);
  await seller.checkpoint(intent);
  await assert.rejects(buyer.approveBlock(intent, '4'), {
    code: SESSION_CODES.UNVERIFIED,
  });
  const voucher = await buyer.approveBlock(intent, '5');
  await seller.acceptBlock(intent, voucher, peer);
  await buyer.acknowledgeBlock(intent);
  const occupied = ordinaryWork(f);
  await seller.releaseBlocks(first.requestId);
  ordinaryLimit(await occupied);
  assert.deepEqual(buyer.snapshot(), seller.snapshot());
  assert.equal(buyer.snapshot().reservedAtomic, String((width - 1) * 10));
  assert.equal(buyer.snapshot().cumulativeAtomic, '5');
  assert.deepEqual(f.calls, ['deposit']);
});

void test('C03 sequential sessions keep one shared queue of 32 operations including block reservations', async (t) => {
  const f = await sessionRig();
  t.after(f.dispose);
  await f.open();
  const queue = ordinaryWork(f);
  const first = f.request(1);
  const overflow = await Promise.allSettled([
    f.buyer.beginBlocks(first),
    f.seller().reserveBlocks(first, f.terms.buyerNodeId),
  ]);
  ordinaryLimit(await queue);
  for (const result of overflow) busy(result);
  assert.equal(f.buyer.snapshot().reservedAtomic, '0');
  assert.equal(f.seller().snapshot().reservedAtomic, '0');
});

async function coldBurst<T>(run: () => Promise<T>) {
  const results = await Promise.allSettled(
    Array.from({ length: limit + 1 }, run),
  );
  for (const row of results.slice(0, limit))
    assert.equal(row.status, 'fulfilled');
  busy(results[limit]!);
  const first = results[0]!;
  assert.equal(first.status, 'fulfilled');
  return first.value;
}

void test('C03 a warm block window reuses one deposit across simultaneous opening and recovery checks', async (t) => {
  const width = limit + 1;
  const f = await sessionRig({ maxInFlight: width });
  t.after(f.dispose);
  await f.buyer.dispose();
  let observations = 0;
  const buyer = await createBatchBuyer({
    ...f.buyerOptions,
    openingStatus: async (_store, signal) => {
      signal.throwIfAborted();
      observations++;
      return OPENING_STATUS.PRESENT;
    },
  });
  t.after(() => buyer.dispose());
  const seller = f.seller();
  const recovery = buyer.openingRecovery;
  assert.ok(recovery);
  const payload = await coldBurst(() => buyer.open(undefined, true));
  assert.equal(await recovery.claim(), true);
  const opened = await coldBurst(() => seller.open(payload));
  await recovery.landed();
  const request = f.request(1, '10');
  const peer = f.terms.buyerNodeId;
  await buyer.beginBlocks(request);
  await seller.reserveBlocks(request, peer);
  const intent = blockIntent(request, 0, '5', true);
  await seller.checkpoint(intent);
  await seller.acceptBlock(intent, await buyer.approveBlock(intent, '5'), peer);
  await buyer.acknowledgeBlock(intent);
  let checks = 0;
  const repeat = <T>(run: () => Promise<T>) =>
    Promise.all(Array.from({ length: width }, run));
  const [clients, hosts] = await Promise.allSettled([
    repeat(() =>
      buyer.open(() => {
        checks++;
      }, true),
    ),
    repeat(() => seller.open(payload)),
  ]);
  assert.equal(clients.status, 'fulfilled');
  assert.equal(hosts.status, 'fulfilled');
  assert.ok(clients.value.every((value) => value === payload));
  assert.ok(hosts.value.every((row) => row.channelId === opened.channelId));
  assert.equal(checks, width);
  const claims = await repeat(() => recovery.claim());
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(recovery.pending(), true);
  const observationsBefore = observations;
  const statuses = await repeat(() => recovery.status(t.signal));
  assert.ok(statuses.every((status) => status === OPENING_STATUS.PRESENT));
  assert.equal(observations - observationsBefore, width);
  await recovery.landed();
  assert.equal(recovery.pending(), false);
  await coldBurst(() => buyer.open());
  await coldBurst(() => recovery.status(t.signal));
  assert.deepEqual(f.calls, ['deposit']);
  assert.equal(buyer.snapshot().cumulativeAtomic, '5');
  assert.deepEqual(buyer.snapshot(), seller.snapshot());
});

void test('C03 confirmed window opening accepts a full burst before the first block reservation', async (t) => {
  const width = limit + 1;
  const f = await sessionRig({ maxInFlight: width });
  t.after(f.dispose);
  const seller = f.seller();
  const payload = await f.buyer.open(undefined, true);
  const opened = await seller.open(payload);
  const results = await Promise.allSettled(
    Array.from({ length: width + 1 }, () => seller.open(payload)),
  );
  busy(results[width]!);
  for (const result of results.slice(0, width)) {
    assert.equal(result.status, 'fulfilled');
    assert.deepEqual(result.value, opened);
  }
  assert.deepEqual(f.calls, ['deposit']);
});

void test('C03 simultaneous signed prefix stops drain every hold independently of ordinary work and reuse the channel', async (t) => {
  const width = limit + 1;
  const f = await sessionRig({ maxInFlight: width });
  t.after(f.dispose);
  const { buyer } = f;
  const seller = f.seller();
  const peer = f.terms.buyerNodeId;
  const payload = await buyer.open(undefined, true);
  const opened = await seller.open(payload);
  const rows = Array.from({ length: width }, (_, i) => f.request(i + 1, '10'));
  for (const row of rows) {
    await buyer.beginBlocks(row);
    await seller.reserveBlocks(row, peer);
  }
  const prefixes = rows.map((row, i) =>
    blockIntent(row, 0, '2', false, String(i * 2)),
  );
  for (const intent of prefixes) {
    await seller.checkpoint(intent);
    await seller.acceptBlock(
      intent,
      await buyer.approveBlock(intent, '2'),
      peer,
    );
    await buyer.acknowledgeBlock(intent);
  }
  assert.equal(buyer.snapshot().reservedAtomic, String(width * 8));
  assert.equal(buyer.snapshot().cumulativeAtomic, String(width * 2));
  assert.deepEqual(seller.snapshot(), buyer.snapshot());
  const openings = Promise.all(
    rows.flatMap(() => [buyer.open(undefined, true), seller.open(payload)]),
  );
  const stops = Promise.allSettled(
    prefixes.flatMap((intent) => [
      buyer.stopAtPrefix!(intent),
      seller.releaseBlocks(intent.bill.requestId),
    ]),
  );
  const [results, ordinary] = await Promise.all([
    stops,
    ordinaryWork(f),
    openings,
  ]);
  assert.equal(
    results.filter((result) => result.status === 'fulfilled').length,
    width * 2,
  );
  ordinaryLimit(ordinary);
  for (const side of [buyer, seller]) {
    assert.equal(side.snapshot().reservedAtomic, '0');
    assert.equal(side.snapshot().cumulativeAtomic, String(width * 2));
    assert.equal(side.snapshot().channelId, opened.channelId);
  }
  const next = f.request(width + 1, '10');
  assert.equal((await buyer.beginBlocks(next)).fresh, true);
  assert.equal((await seller.reserveBlocks(next, peer)).fresh, true);
  await seller.releaseBlocks(next.requestId);
  assert.equal(seller.snapshot().reservedAtomic, '10');
  assert.deepEqual(buyer.snapshot(), seller.snapshot());
  assert.deepEqual(f.calls, ['deposit']);
});

void test('C03 only explicit, confirmed unbilled failures can release a full window before teardown', async (t) => {
  const width = limit + 1;
  const f = await sessionRig({ maxInFlight: width });
  t.after(f.dispose);
  const seller = f.seller();
  const peer = f.terms.buyerNodeId;
  await seller.open(await f.buyer.open(undefined, true));
  const rows = Array.from({ length: width }, (_, i) => f.request(i + 1, '10'));
  await Promise.all(rows.map((row) => seller.reserveBlocks(row, peer)));
  const released = await Promise.allSettled(
    rows.map(async (row) => {
      assert.equal(await seller.releaseUnbilled!(row.requestId), true);
      await seller.releaseBlocks(row.requestId);
    }),
  );
  assert.equal(
    released.filter((row) => row.status === 'fulfilled').length,
    width,
  );
  assert.equal(seller.snapshot().reservedAtomic, '0');
  const uncertain = f.request(width + 1, '10');
  await seller.reserveBlocks(uncertain, peer);
  const intent = blockIntent(uncertain, 0, '2');
  await seller.checkpoint(intent);
  assert.equal(await seller.releaseUnbilled!(uncertain.requestId), false);
  await seller.releaseBlocks(uncertain.requestId);
  await assert.rejects(seller.stopAtPrefix!(intent), {
    code: SESSION_CODES.BINDING,
  });
  assert.equal(seller.snapshot().reservedAtomic, '10');
  assert.equal(seller.snapshot().cumulativeAtomic, '0');
  assert.deepEqual(f.calls, ['deposit']);
});

void test('C03 a full window of buyer refusals releases only matching unsigned holds and preserves counted history', async (t) => {
  const width = limit + 1;
  const f = await sessionRig({ maxInFlight: width });
  t.after(f.dispose);
  const { buyer } = f;
  const { channelId } = await f
    .seller()
    .open(await buyer.open(undefined, true));
  const rows = Array.from({ length: width }, (_, i) => f.request(i + 1, '10'));
  await Promise.all(
    rows.map((row) => buyer.beginBlocks(row, row.requestDigest)),
  );
  const first = rows[0]!;
  const second = rows[1]!;
  const mismatches = [
    buyer.releaseDeclined!('other', first, true),
    buyer.releaseDeclined!(
      channelId,
      { ...first, requestDigest: second.requestDigest },
      true,
    ),
    buyer.releaseDeclined!(channelId, { ...first, maxAtomic: '11' }, true),
  ];
  await Promise.all(
    mismatches.map((mismatch) =>
      assert.rejects(mismatch, { code: SESSION_CODES.UNVERIFIED }),
    ),
  );
  assert.equal(buyer.snapshot().reservedAtomic, String(width * 10));
  const declined = Promise.allSettled(
    rows.map((row) => buyer.releaseDeclined!(channelId, row, row !== first)),
  );
  const [results, ordinary] = await Promise.all([declined, ordinaryWork(f)]);
  assert.equal(
    results.filter((result) => result.status === 'fulfilled').length,
    width,
  );
  ordinaryLimit(ordinary);
  assert.equal(buyer.snapshot().reservedAtomic, '0');
  assert.equal(buyer.snapshot().cumulativeAtomic, '0');
  await assert.rejects(buyer.beginBlocks(second), {
    code: SESSION_CODES.BINDING,
  });
  assert.equal((await buyer.beginBlocks(first)).fresh, true);
  assert.equal(buyer.snapshot().channelId, channelId);
  assert.deepEqual(f.calls, ['deposit']);
});
