import assert from 'node:assert/strict';
import test from 'node:test';

import { buyerKeyCeiling } from '@gyblos/core/buyer-key-budget';

void test('the ceiling never exceeds what remains on the key', () => {
  assert.equal(buyerKeyCeiling('100', '100', '0', '50'), '0');
  assert.equal(buyerKeyCeiling('100', '90', '0', '50'), '10');
  assert.equal(buyerKeyCeiling('100', '10', '0', '50'), '50');
});
