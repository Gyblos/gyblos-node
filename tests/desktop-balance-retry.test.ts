import assert from 'node:assert/strict';
import { test } from 'node:test';

import { balanceRetryDelay } from '@gyblos/desktop/status-balance';

void test('a failed balance read is retried twice in the background, then left to the buyer', () => {
  assert.equal(balanceRetryDelay({ balanceAtomic: null }, 0), 5_000);
  assert.equal(balanceRetryDelay({ balanceAtomic: null }, 1), 15_000);
  assert.equal(balanceRetryDelay({ balanceAtomic: null }, 2), null);
});

void test('a known or missing balance is never retried', () => {
  assert.equal(balanceRetryDelay({ balanceAtomic: '2000000' }, 0), null);
  assert.equal(balanceRetryDelay(null, 0), null);
});
