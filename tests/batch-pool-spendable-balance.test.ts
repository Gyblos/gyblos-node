import assert from 'node:assert/strict';
import { test } from 'node:test';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import {
  createBatchBuyer,
  inspectBatchPool,
  type UnconfirmedDeposit,
} from '@gyblos/payments-upto/batch-session';
import { OPENING_STATUS } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

void test('a new channel can spend the wallet balance less the deposits still opening for other sellers', async (t) => {
  const f = await multisellerLoopback(
    null,
    '1000000',
    undefined,
    undefined,
    '1500000',
  );
  t.after(f.close);
  const pool = await f.options.pool();
  const signal = new AbortController().signal;
  assert.equal(await pool.spendableBalance?.(f.b.terms, signal), '1500000');
  await pool.allocate(f.a.terms);
  assert.equal(await pool.spendableBalance?.(f.b.terms, signal), '500000');
  assert.equal((await inspectBatchPool(f.paths)).length, 1);
});

const REQUEST_ID = 'ab'.repeat(16);

async function signedDeposit(t: { after(run: () => Promise<void>): void }) {
  const reads: (readonly UnconfirmedDeposit[] | undefined)[] = [];
  const funded: (readonly UnconfirmedDeposit[])[] = [];
  const f = await multisellerLoopback(
    null,
    '1000000',
    async (_terms, unsignedAtomic, unconfirmed) => {
      assert.equal(unsignedAtomic, '0');
      funded.push(unconfirmed);
    },
    undefined,
    async (_terms, _signal, unconfirmed) => {
      reads.push(unconfirmed);
      return '500000';
    },
  );
  t.after(f.close);
  const pool = await f.options.pool();
  const { sellerNodeId } = f.a.terms;
  await pool.allocate(f.a.terms);
  await pool.begin(sellerNodeId, REQUEST_ID);
  const buyer = await createBatchBuyer({
    ...f.a.buyerOptions,
    paths: batchPoolChannelPaths(f.paths, sellerNodeId),
    openingStatus: async () => OPENING_STATUS.UNKNOWN,
  });
  t.after(() => buyer.dispose());
  const payload = await buyer.open();
  const signed = {
    channelId: buyer.snapshot().channelId,
    depositAtomic: '1000000',
    openSlot: '1',
  };
  const held = async () => {
    const balance = await pool.spendableBalance?.(
      f.b.terms,
      new AbortController().signal,
    );
    assert.equal(balance, '500000');
    return reads.at(-1);
  };
  return { f, pool, sellerNodeId, buyer, payload, signed, funded, held };
}

void test('a signed deposit is passed to the wallet read until its channel has charged once', async (t) => {
  const { f, pool, buyer, payload, signed, funded, held } =
    await signedDeposit(t);
  assert.deepEqual(await held(), [signed]);

  await pool.allocate(f.b.terms);
  assert.deepEqual(funded, [[], [signed]]);

  const request = {
    requestId: REQUEST_ID,
    requestDigest: 'cd'.repeat(32),
    maxAtomic: '10',
  };
  await buyer.begin(request);
  assert.deepEqual(await held(), [signed]);

  const seller = f.a.seller();
  await seller.open(payload);
  await seller.reserve(request, f.a.terms.buyerNodeId);
  await buyer.approve(await seller.finish(REQUEST_ID, '10'), '10');
  assert.deepEqual(await held(), []);
});

void test('a signed deposit is held once it was sent, and not when its question ended before sending it', async (t) => {
  const { pool, sellerNodeId, buyer, signed, held } = await signedDeposit(t);
  assert.equal(await pool.resolve(sellerNodeId, REQUEST_ID), true);
  assert.deepEqual(await held(), []);

  assert.equal(await buyer.openingRecovery?.claim(), true);
  assert.deepEqual(await held(), [signed]);
});

void test('an opening counts as on its way only once it is handed to its seller', async (t) => {
  const { buyer } = await signedDeposit(t);
  assert.equal(buyer.openingRecovery?.pending(), false);
  assert.equal(await buyer.openingRecovery?.claim(), true);
  assert.equal(buyer.openingRecovery?.pending(), true);
});

void test('a sent deposit stays held after its seller declined the first question', async (t) => {
  const { pool, sellerNodeId, buyer, signed, held } = await signedDeposit(t);
  const request = {
    requestId: REQUEST_ID,
    requestDigest: 'cd'.repeat(32),
    maxAtomic: '10',
  };
  await buyer.openingRecovery?.claim();
  await buyer.begin(request);
  await buyer.releaseDeclined?.(signed.channelId, request, false);
  assert.equal(await pool.resolve(sellerNodeId), true);
  assert.deepEqual(await held(), [signed]);
});

void test('a sent deposit stops being held once its seller refused to send it', async (t) => {
  const { pool, sellerNodeId, buyer, signed, held } = await signedDeposit(t);
  await buyer.openingRecovery?.claim();
  assert.equal(await pool.resolve(sellerNodeId, REQUEST_ID), true);
  assert.deepEqual(await held(), [signed]);
  await buyer.openingRecovery?.refused();
  assert.equal(buyer.openingRecovery?.pending(), true);
  assert.equal(await buyer.openingRecovery?.claim(), false);
  assert.deepEqual(await held(), []);

  await pool.begin(sellerNodeId, 'ef'.repeat(16));
  assert.deepEqual(await held(), []);
  assert.equal(await pool.resolve(sellerNodeId), true);
});
