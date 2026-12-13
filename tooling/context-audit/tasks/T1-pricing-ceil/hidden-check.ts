import assert from 'node:assert/strict';
import test from 'node:test';

import { chargeV2 } from '@gyblos/core/pricing-v2';

void test('the metered charge rounds up to one atomic unit', () => {
  assert.equal(
    chargeV2(
      { input: 1, output: 0 },
      { inputAtomicPerMtok: '1', outputAtomicPerMtok: '0' },
    ),
    1n,
  );
  assert.equal(
    chargeV2(
      { input: 1, output: 1 },
      { inputAtomicPerMtok: '1', outputAtomicPerMtok: '1' },
    ),
    1n,
  );
});
