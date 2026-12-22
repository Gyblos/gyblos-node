import assert from 'node:assert/strict';
import test from 'node:test';

import { sellerCapacity } from '@gyblos/node/control-readiness';
import { sellerLimits } from '@gyblos/node/node-config-limits';

void test('without a limit a seller has no shared slots and one paid turn', () => {
  assert.deepEqual(sellerCapacity(sellerLimits()), {
    perOffer: 1,
    slots: undefined,
    operations: 1,
  });
});

void test('a limit of one shares a single slot between every offer', () => {
  const capacity = sellerCapacity({
    ...sellerLimits(),
    maxConcurrentRequests: 1,
  });
  assert.equal(capacity.perOffer, 1);
  assert.equal(capacity.operations, 1);
  assert.ok(capacity.slots?.take());
  assert.equal(capacity.slots?.full, true);
});

void test('a higher limit gives every offer that many places and the transport its operations', () => {
  const limits = sellerLimits();
  const capacity = sellerCapacity({
    ...limits,
    transport: { ...limits.transport, maxConcurrent: 10 },
    maxConcurrentRequests: 5,
  });
  assert.equal(capacity.perOffer, 5);
  assert.equal(capacity.operations, 10);
  for (let index = 0; index < 5; index++)
    assert.ok(capacity.slots?.take(), String(index));
  assert.equal(capacity.slots?.full, true);
});
