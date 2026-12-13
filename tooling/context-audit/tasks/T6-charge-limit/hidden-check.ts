import assert from 'node:assert/strict';
import test from 'node:test';

import { chargeV2 } from '@gyblos/core/pricing-v2';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';

void test('a token count above the context maximum is rejected', () => {
  assert.throws(() =>
    chargeV2(
      { input: PUBLIC_RECORD_LIMITS.maxContextTokens + 1, output: 0 },
      { inputAtomicPerMtok: '1', outputAtomicPerMtok: '0' },
    ),
  );
});
