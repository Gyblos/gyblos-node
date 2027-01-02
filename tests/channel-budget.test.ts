import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  createBatchBuyer,
  createBatchSeller,
} from '@gyblos/payments-upto/batch-session';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import {
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { sessionRig } from './support/batch-session';
import { blockIntent } from './support/session-block-intent';

void test('F05 byte exhaustion refuses a reservation before publication and leaves the journal usable', async (t) => {
  const f = await sessionRig({ maxInFlight: 8 });
  t.after(f.dispose);
  await f.open();
  const { stateBytes } = BATCH_SESSION_DEFAULTS;
  const before = f.buyer.snapshot();
  const size = (await stat(f.buyerOptions.paths.state)).size;
  const row = f.request(1);
  try {
    Object.assign(BATCH_SESSION_DEFAULTS, { stateBytes: size + 1 });
    await assert.rejects(f.buyer.beginBlocks(row), {
      code: SESSION_CODES.LIMIT,
    });
    assert.deepEqual(f.buyer.snapshot(), before);
    assert.equal((await stat(f.buyerOptions.paths.state)).size, size);
  } finally {
    Object.assign(BATCH_SESSION_DEFAULTS, { stateBytes });
  }
  await f.buyer.beginBlocks(row);
  assert.equal(f.buyer.snapshot().reservedAtomic, row.maxAtomic);
});

void test('F05 two live holds reach the 65536 request ceiling with a synthetic folded history', async (t) => {
  const f = await sessionRig({ maxInFlight: 8 });
  const { channelId } = await f.open();
  await f.dispose();
  const { stateBytes, maxChannelRequests } = BATCH_SESSION_DEFAULTS;
  assert.equal(maxChannelRequests, 65536);
  for (const { state } of [f.buyerOptions.paths, f.sellerOptions.paths]) {
    const raw = await readPrivateFile(state, stateBytes);
    assert.ok(raw);
    const opened: unknown = JSON.parse(raw);
    assert.ok(opened && typeof opened === 'object' && !Array.isArray(opened));
    await writePrivateFile(
      state,
      JSON.stringify({
        ...opened,
        folded: { count: maxChannelRequests - 2, atomic: '0', rows: '' },
      }),
      stateBytes,
    );
  }
  const buyer = await createBatchBuyer(f.buyerOptions);
  const seller = await createBatchSeller(f.sellerOptions);
  t.after(async () => {
    await buyer.dispose();
    await seller.dispose();
  });
  const peer = f.terms.buyerNodeId;
  for (const row of [f.request(1), f.request(2)]) {
    await buyer.beginBlocks(row);
    await seller.reserveBlocks(row, peer);
  }
  await assert.rejects(buyer.beginBlocks(f.request(3)), {
    code: SESSION_CODES.LIMIT,
  });
  await assert.rejects(seller.reserveBlocks(f.request(3), peer), {
    code: SESSION_CODES.LIMIT,
  });
  for (const side of [buyer, seller])
    assert.equal(side.snapshot().reservedAtomic, '400');
  for (const row of [f.request(2), f.request(1)]) {
    assert.ok(await seller.releaseUnbilled?.(row.requestId));
    await buyer.releaseDeclined?.(channelId, row, true);
  }
  assert.equal((await seller.close()).refundedAtomic, f.terms.depositAtomic);
});

async function paddedWindow(t: TestContext, room: number) {
  const f = await sessionRig({ maxInFlight: 8, depositAtomic: '1000000' });
  await f.open();
  await f.dispose();
  const paths = [f.buyerOptions.paths, f.sellerOptions.paths];
  const { stateBytes } = BATCH_SESSION_DEFAULTS;
  for (const { state } of paths) {
    const raw = await readPrivateFile(state, stateBytes);
    assert.ok(raw);
    const record: unknown = JSON.parse(raw);
    assert.ok(
      record &&
        typeof record === 'object' &&
        'pending' in record &&
        record.pending &&
        typeof record.pending === 'object',
    );
    const pending = { ...record.pending, padding: '' };
    const padded = { ...record, pending };
    pending.padding = '0'.repeat(
      stateBytes - room - Buffer.byteLength(JSON.stringify(padded)),
    );
    await writePrivateFile(state, JSON.stringify(padded), stateBytes);
    assert.equal((await stat(state)).size, stateBytes - room);
  }
  const buyer = await createBatchBuyer(f.buyerOptions);
  const seller = await createBatchSeller(f.sellerOptions);
  t.after(async () => {
    await buyer.dispose();
    await seller.dispose();
  });
  return { f, buyer, seller, peer: f.terms.buyerNodeId, paths };
}

void test('F05 an unsigned hold that fits without room for its checkpoint is refused before publication', async (t) => {
  const room = 350;
  const { buyer, seller, f, peer, paths } = await paddedWindow(t, room);
  const request = f.request(1, '10');
  for (const operation of [
    () => buyer.beginBlocks(request),
    () => seller.reserveBlocks(request, peer),
  ]) {
    await assert.rejects(operation(), { code: SESSION_CODES.LIMIT });
  }
  for (const { state } of paths)
    assert.equal(
      (await stat(state)).size,
      BATCH_SESSION_DEFAULTS.stateBytes - room,
    );
  for (const side of [buyer, seller])
    assert.equal(side.snapshot().reservedAtomic, '0');
});

void test('F05 a whole-request window rejects holds without room for their terminal bills', async (t) => {
  const room = 300;
  const { buyer, seller, f, peer, paths } = await paddedWindow(t, room);
  const request = f.request(1, '10');
  for (const operation of [
    () => buyer.begin(request),
    () => seller.reserve(request, peer),
  ]) {
    await assert.rejects(operation(), { code: SESSION_CODES.LIMIT });
  }
  for (const { state } of paths)
    assert.equal(
      (await stat(state)).size,
      BATCH_SESSION_DEFAULTS.stateBytes - room,
    );
  for (const side of [buyer, seller])
    assert.equal(side.snapshot().reservedAtomic, '0');
});

void test('F05 a whole-request window budgets every open bill and drains in reverse at the byte limit', async (t) => {
  const { buyer, seller, f, peer } = await paddedWindow(t, 5600);
  const rows = [f.request(1, '10'), f.request(2, '10'), f.request(3, '10')];
  for (const row of rows) {
    await buyer.begin(row);
    await seller.reserve(row, peer);
  }
  const extra = f.request(4, '10');
  await assert.rejects(buyer.begin(extra), { code: SESSION_CODES.LIMIT });
  await assert.rejects(seller.reserve(extra, peer), {
    code: SESSION_CODES.LIMIT,
  });
  for (const row of rows.reverse()) {
    const bill = await seller.finish(row.requestId, '10');
    await seller.accept(bill, await buyer.approve(bill, '10'), peer);
    await buyer.acknowledge(row.requestId);
  }
  for (const side of [buyer, seller])
    assert.equal(side.snapshot().reservedAtomic, '0');
  const closed = await seller.close();
  assert.equal(closed.chargedAtomic, '30');
  assert.equal(closed.refundedAtomic, '999970');
});

void test('F05 a journal near the byte limit drains every admitted prefix and terminal after refusing the next hold', async (t) => {
  const room = 7600;
  const { buyer, seller, f, peer, paths } = await paddedWindow(t, room);
  let peak = 0;
  async function sample() {
    const sizes = await Promise.all(
      paths.map(async ({ state }) => (await stat(state)).size),
    );
    peak = Math.max(peak, ...sizes);
    assert.ok(peak <= BATCH_SESSION_DEFAULTS.stateBytes);
  }
  const rows = [1, 2, 3].map((id) => f.request(id, '200000'));
  for (const row of rows) {
    await buyer.beginBlocks(row, row.requestDigest);
    await seller.reserveBlocks(row, peer);
  }
  const extra = f.request(4, '200000');
  await assert.rejects(buyer.beginBlocks(extra, extra.requestDigest), {
    code: SESSION_CODES.LIMIT,
  });
  await assert.rejects(seller.reserveBlocks(extra, peer), {
    code: SESSION_CODES.LIMIT,
  });
  for (const side of [buyer, seller])
    assert.equal(side.snapshot().reservedAtomic, '600000');
  let total = 0;
  for (const terminal of [false, true]) {
    for (const row of terminal ? [...rows].reverse() : rows) {
      total += 100000;
      const amount = terminal ? 200000 : 100000;
      const intent = blockIntent(
        row,
        Number(terminal),
        String(amount),
        terminal,
        String(total - amount),
      );
      intent.usage.inputTokens = PUBLIC_RECORD_LIMITS.maxContextTokens;
      intent.usage.outputTokens =
        BATCH_CHANNEL.maxOutputTokens - (terminal ? 0 : 1);
      await seller.checkpoint(intent);
      const voucher = await buyer.approveBlock(intent, String(amount));
      await sample();
      await seller.acceptBlock(intent, voucher, peer);
      await buyer.acknowledgeBlock(intent);
      await sample();
    }
  }
  for (const side of [buyer, seller]) {
    assert.equal(side.snapshot().reservedAtomic, '0');
    assert.equal(side.snapshot().cumulativeAtomic, '600000');
  }
  const closed = await seller.close();
  assert.equal(closed.chargedAtomic, '600000');
  assert.equal(closed.refundedAtomic, '400000');
  await sample();
  t.diagnostic(
    JSON.stringify({
      room,
      admitted: rows.length,
      peak,
      limit: BATCH_SESSION_DEFAULTS.stateBytes,
    }),
  );
});
