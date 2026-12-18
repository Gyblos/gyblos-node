import assert from 'node:assert/strict';
import { test } from 'node:test';

import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';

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
