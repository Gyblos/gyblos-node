import assert from 'node:assert/strict';
import { test } from 'node:test';

import { nativeListing, nativeSeller } from './support/gateway-seller';
import { NATIVE_CAPABILITY } from './support/native-runtime';

void test(
  'the native Gateway fixture renews a signed listing when the readiness observation outlives its catalog',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const seller = await nativeSeller(true);
    t.after(() => seller.server.close());
    const first = await nativeListing(seller);
    const before = first.catalog.record;
    const current = await nativeListing(seller);
    assert.equal(current.catalog.record.sequence, before.sequence);
    t.mock.timers.setTime(before.expiresAt + 1);
    const after = await nativeListing(seller);
    assert.equal(after.catalog.record.nodeId, before.nodeId);
    assert.ok(after.catalog.record.sequence > before.sequence);
    assert.ok(after.catalog.record.expiresAt > Date.now());
    assert.ok(
      after.presence.record.expiresAt <= after.catalog.record.expiresAt,
    );
    assert.deepEqual(seller.records.current(), after.catalog);
  },
);
