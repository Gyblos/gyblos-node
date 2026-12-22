import assert from 'node:assert/strict';
import test from 'node:test';

import { CONTROL_CAPACITY } from '@gyblos/core/constants';
import { SELLER_LIMIT_CEILINGS } from '@gyblos/node/constants';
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

void test('the highest limit leaves a control connection for every paid operation', () => {
  const { operations } = sellerCapacity(
    sellerLimits({
      maxConcurrentRequests: SELLER_LIMIT_CEILINGS.maxConcurrentRequests,
    }),
  );
  assert.ok(operations <= CONTROL_CAPACITY.connections);
});

void test('the configured limit gives the paid turns and the transport the same number of operations', () => {
  for (const requests of [2, 5, 16]) {
    const limits = sellerLimits({ maxConcurrentRequests: requests });
    const { perOffer, operations } = sellerCapacity(limits);
    assert.equal(perOffer, requests);
    assert.equal(operations, 2 * requests);
    assert.equal(limits.transport.maxConcurrent, operations);
  }
});
