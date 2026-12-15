import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';

import { multisellerLoopback } from './support/multiseller-session';

void test('a held-opening release refuses an unknown seller and a landed channel', async (t) => {
  const fixture = await multisellerLoopback();
  const buyer = createBuyerSessionPool(fixture.options);
  t.after(async () => {
    await buyer.close();
    await fixture.close();
  });
  await buyer.execute(
    await fixture.offers[0]!.quote(1),
    fixture.offers[0]!.input,
    new AbortController().signal,
  );
  const before = await inspectBatchPool(fixture.paths);
  assert.equal(
    before.some((row) => row.stored?.openingPending === true),
    false,
  );
  const signal = new AbortController().signal;

  assert.equal(await buyer.releaseHeldOpening('ff'.repeat(32), signal), false);
  assert.equal(
    await buyer.releaseHeldOpening(fixture.a.terms.sellerNodeId, signal),
    false,
  );
  assert.deepEqual(await inspectBatchPool(fixture.paths), before);
});

void test('a held-opening release refuses a lost approval whose opening is not proven absent', async (t) => {
  const fixture = await multisellerLoopback();
  const buyer = createBuyerSessionPool(fixture.options);
  t.after(async () => {
    await buyer.close();
    await fixture.close();
  });
  t.mock.method(fixture.a.seller(), 'accept', async () => {
    throw new Error('Synthetic lost approval');
  });
  await assert.rejects(
    buyer.execute(
      await fixture.offers[0]!.quote(1),
      fixture.offers[0]!.input,
      new AbortController().signal,
    ),
  );
  const before = await inspectBatchPool(fixture.paths);
  const signal = new AbortController().signal;

  assert.equal(await buyer.releaseHeldOpening('ff'.repeat(32), signal), false);
  assert.equal(
    await buyer.releaseHeldOpening(fixture.a.terms.sellerNodeId, signal),
    false,
  );
  assert.deepEqual(await inspectBatchPool(fixture.paths), before);
});
