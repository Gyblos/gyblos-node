import assert from 'node:assert/strict';
import { test } from 'node:test';

import { balanceRetryDelay } from '@gyblos/desktop/status-balance';

void test('a failed balance read is retried soon and then every minute until it succeeds', () => {
  assert.equal(balanceRetryDelay({ balanceAtomic: null }, 0), 5_000);
  assert.equal(balanceRetryDelay({ balanceAtomic: null }, 1), 15_000);
  assert.equal(balanceRetryDelay({ balanceAtomic: null }, 2), 60_000);
  assert.equal(balanceRetryDelay({ balanceAtomic: null }, 500), 60_000);
});

void test('a missing funding answer is retried like a failed balance read', () => {
  assert.equal(balanceRetryDelay(null, 0), 5_000);
  assert.equal(balanceRetryDelay(null, 2), 60_000);
});

void test('a known balance is never retried', () => {
  assert.equal(balanceRetryDelay({ balanceAtomic: '2000000' }, 0), null);
  assert.equal(balanceRetryDelay({ balanceAtomic: '0' }, 7), null);
});
