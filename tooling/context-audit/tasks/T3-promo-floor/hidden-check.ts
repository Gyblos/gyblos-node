import assert from 'node:assert/strict';
import test from 'node:test';

import { discountPricesV2 } from '@gyblos/core/promo-codes';

void test('a discount rounds down and never overcharges', () => {
  assert.deepEqual(
    discountPricesV2(
      { inputAtomicPerMtok: '100', outputAtomicPerMtok: '1000' },
      1000,
    ),
    { inputAtomicPerMtok: '90', outputAtomicPerMtok: '900' },
  );
});
