import assert from 'node:assert/strict';
import test from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { CONTROL_CAPACITY } from '@gyblos/core/constants';
import { SELLER_LIMIT_CEILINGS } from '@gyblos/node/constants';
import { sellerCapacity, sellerLimits } from '@gyblos/node/node-config-limits';

void test('without a limit a seller with one offer takes one request and one paid turn', () => {
  assert.deepEqual(sellerCapacity(sellerLimits()), {
    perOffer: 1,
    slots: undefined,
    requests: 1,
    paidStreams: 1,
    operations: 1,
  });
});

void test('without a limit a seller takes one request per offer, with the turns and connections for all', () => {
  for (const offers of [2, 5, 32]) {
    const limits = sellerLimits({}, offers);
    const capacity = sellerCapacity(limits, offers);
    const requests = Math.min(offers, BATCH_SESSION_DEFAULTS.maxSessions);
    assert.equal(limits.maxConcurrentRequests, undefined);
    assert.equal(capacity.perOffer, 1);
    assert.equal(!!capacity.slots, offers > requests);
    assert.equal(capacity.requests, requests);
    assert.equal(capacity.operations, 2 * requests);
    assert.equal(limits.transport.maxConcurrent, 2 * requests);
    assert.ok(limits.transport.maxConnections >= 4 * requests);
  }
});

void test('without a limit more offers never open more connections than the file budget covers', () => {
  const { transport } = sellerLimits(
    { requestsPerMinute: 30, globalRequestsPerMinute: 300 },
    5,
  );
  assert.equal(transport.maxConnections, 10);
  assert.equal(
    sellerLimits({ maxConnections: 8 }, 5).transport.maxConnections,
    8,
  );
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

void test('unconfigured offers above the default pool share that many slots', () => {
  const upper = BATCH_SESSION_DEFAULTS.maxSessions;
  for (const count of [upper, upper + 1, 32]) {
    const offers = Array.from({ length: count }, () => ({}));
    const capacity = sellerCapacity(sellerLimits({}, offers), offers);
    assert.equal(capacity.perOffer, 1);
    assert.equal(capacity.requests, upper);
    if (count === upper) {
      assert.equal(capacity.slots, undefined);
      continue;
    }
    const slots = capacity.slots;
    assert.ok(slots);
    const holds = offers.map(() => slots.take());
    assert.equal(holds.filter(Boolean).length, upper);
    holds[0]!.free();
    assert.ok(slots.take());
    assert.equal(slots.take(), undefined);
  }
});

void test('signed paid streams are independent of control connections and bounded by seller slots', () => {
  for (const width of [32, 128, 500]) {
    const caps = sellerCapacity(sellerLimits({ maxConcurrentRequests: width }));
    assert.equal(caps.paidStreams, width);
    assert.ok(caps.operations <= CONTROL_CAPACITY.connections);
  }
});
