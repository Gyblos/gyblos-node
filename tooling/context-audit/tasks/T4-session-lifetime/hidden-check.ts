import assert from 'node:assert/strict';
import test from 'node:test';

import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';

void test('the guided buyer default keeps a one-hour session', () => {
  assert.equal(BUYER_SESSION_DEFAULT_POLICY.lifetimeMs, 3_600_000);
});
