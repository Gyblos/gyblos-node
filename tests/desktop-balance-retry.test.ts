import assert from 'node:assert/strict';
import { test } from 'node:test';

import { balanceRetryDelay } from '@gyblos/desktop/status-balance';

const PAYER = '11111111111111111111111111111111';
const FAILED = { balanceAtomic: null };

void test('a failed balance read is retried soon and then every two minutes until it succeeds', () => {
  assert.deepEqual(
    [0, 1, 2, 3, 500].map((retries) =>
      balanceRetryDelay(FAILED, retries, PAYER),
    ),
    [5_000, 15_000, 60_000, 120_000, 120_000],
  );
});

void test('a missing funding answer is retried like a failed balance read', () => {
  assert.equal(balanceRetryDelay(null, 0, PAYER), 5_000);
  assert.equal(balanceRetryDelay(null, 3, PAYER), 120_000);
});

void test('a missing funding answer is not retried while there is no paying wallet', () => {
  assert.equal(balanceRetryDelay(null, 0, undefined), null);
  assert.equal(balanceRetryDelay(FAILED, 0, undefined), 5_000);
});

void test('a known balance is never retried', () => {
  assert.equal(balanceRetryDelay({ balanceAtomic: '2000000' }, 0, PAYER), null);
  assert.equal(balanceRetryDelay({ balanceAtomic: '0' }, 7, PAYER), null);
});
