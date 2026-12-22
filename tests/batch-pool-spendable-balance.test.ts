import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  inspectBatchPool,
  type UnconfirmedDeposit,
} from '@gyblos/payments-upto/batch-session';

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

void test('a signed deposit is passed to the wallet read until its channel has charged once', async (t) => {
  const reads: (readonly UnconfirmedDeposit[] | undefined)[] = [];
  const funded: (readonly UnconfirmedDeposit[])[] = [];
  const f = await multisellerLoopback(
    null,
    '1000000',
    async (_terms, inFlightAtomic, unconfirmed) => {
      assert.equal(inFlightAtomic, '0');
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
  const signal = new AbortController().signal;
  const requestId = 'ab'.repeat(16);
  const sellerNodeId = f.a.terms.sellerNodeId;
  await pool.allocate(f.a.terms);
  await pool.begin(sellerNodeId, requestId);
  const buyer = await (await pool.backend(sellerNodeId)).create(f.a.terms);
  t.after(() => buyer.dispose());
  const payload = await buyer.open();
  const signed = {
    channelId: buyer.snapshot().channelId,
    depositAtomic: '1000000',
    openSlot: '1',
  };
  assert.equal(await pool.spendableBalance?.(f.b.terms, signal), '500000');
  assert.deepEqual(reads.at(-1), [signed]);

  await pool.allocate(f.b.terms);
  assert.deepEqual(funded, [[], [signed]]);

  const request = {
    requestId,
    requestDigest: 'cd'.repeat(32),
    maxAtomic: '10',
  };
  await buyer.begin(request);
  await pool.spendableBalance?.(f.b.terms, signal);
  assert.deepEqual(reads.at(-1), [signed]);

  const seller = f.a.seller();
  await seller.open(payload);
  await seller.reserve(request, f.a.terms.buyerNodeId);
  await buyer.approve(await seller.finish(requestId, '10'), '10');
  await pool.spendableBalance?.(f.b.terms, signal);
  assert.deepEqual(reads.at(-1), []);
});
