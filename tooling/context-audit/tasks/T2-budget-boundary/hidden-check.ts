import assert from 'node:assert/strict';
import test from 'node:test';

import { permitsBuyerKeyReservation } from '@gyblos/core/buyer-key-budget';

void test('spending exactly the remaining limit is allowed', () => {
  assert.equal(permitsBuyerKeyReservation('100', '100', '0', '0'), true);
  assert.equal(permitsBuyerKeyReservation('100', '60', '40', '0'), true);
  assert.equal(permitsBuyerKeyReservation('100', '100', '1', '0'), false);
});
