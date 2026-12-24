import assert from 'node:assert/strict';
import test from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { createConnectionAdmission } from '@gyblos/transport-iroh/admission';
import { CONNECTION_FAMILIES } from '@gyblos/transport-iroh/constants';
import { createPeerLimiter } from '@gyblos/transport-iroh/limiter';

const { CONTROL, DATA } = CONNECTION_FAMILIES;
type Limiter = ReturnType<typeof createPeerLimiter>;

function question(limiter: Limiter, buyer: string, paid: boolean) {
  const quote = limiter.register(buyer, CONTROL);
  if (!quote) return false;
  const data = limiter.registerQuery(buyer, DATA);
  const slot = data && limiter.enterQuery(buyer);
  const admitted = slot !== undefined && limiter.consume(buyer);
  if (admitted && paid) limiter.delivered(buyer);
  slot?.();
  data?.();
  quote();
  return admitted;
}
function answered(limiter: Limiter, buyer: string, paid: boolean) {
  let total = 0;
  while (total <= 1_000 && question(limiter, buyer, paid)) total++;
  return total;
}

void test('a buyer that pays for its answers gets 120 a minute, and one that does not gets 30', () => {
  const limiter = createPeerLimiter(() => 0);
  assert.equal(answered(limiter, 'payer', true), 120);
  assert.equal(answered(limiter, 'unpaid', false), 30);
});

void test('a buyer whose control connection stays open is not held to its first grant', () => {
  const limiter = createPeerLimiter(() => 0);
  assert.ok(limiter.register('payer', CONTROL));
  assert.ok(limiter.registerQuery('payer', DATA));
  let total = 0;
  for (;;) {
    const slot = limiter.enterQuery('payer');
    assert.ok(slot);
    const admitted = limiter.consume('payer');
    if (admitted) limiter.delivered('payer');
    slot();
    if (!admitted) break;
    total++;
  }
  assert.equal(total, 120);
});

void test('answers that were not paid keep counting against the lower limit', () => {
  const limiter = createPeerLimiter(() => 0);
  for (let index = 0; index < 50; index++)
    assert.ok(question(limiter, 'mixed', true));
  assert.equal(answered(limiter, 'mixed', false), 30);
  assert.equal(question(limiter, 'mixed', true), false);
});

void test('a payment is credited once for each question and never without one', () => {
  const limiter = createPeerLimiter(() => 0);
  for (let index = 0; index < 100; index++) limiter.delivered('stranger');
  assert.equal(answered(limiter, 'stranger', false), 30);
});

void test('one buyer paying at full speed leaves every other place its whole allowance', () => {
  for (const payerFirst of [true, false]) {
    const limiter = createPeerLimiter(() => 0);
    const others = Array.from(
      { length: TRANSPORT_LIMITS.maxConnections - 1 },
      (_, index) => `other-${index}`,
    );
    if (payerFirst) assert.equal(answered(limiter, 'payer', true), 120);
    const held = payerFirst
      ? []
      : others.map((buyer) => limiter.register(buyer, CONTROL));
    if (!payerFirst) {
      assert.ok(held.every(Boolean));
      assert.equal(answered(limiter, 'payer', true), 120);
      for (const release of held) release?.();
    }
    for (let index = 0; index < TRANSPORT_LIMITS.requestsPerWindow; index++)
      for (const buyer of others)
        assert.ok(question(limiter, buyer, true), `${buyer} ${index}`);
  }
});

void test('the connections of 120 paid questions fit in the connection budgets', () => {
  const admission = createConnectionAdmission(() => 0);
  const connect = (family: typeof CONTROL | typeof DATA) => {
    for (let attempt = 0; attempt < 2; attempt++)
      assert.ok(admission.attempt('ip:192.0.2.1'));
    const release = admission.established('payer', family);
    assert.ok(release);
    release();
  };
  connect(DATA);
  for (let index = 0; index < 120; index++) {
    connect(CONTROL);
    connect(CONTROL);
  }
});

void test('the wait is what is left of the minute, only for the buyer that reached its own limit', () => {
  let now = 0;
  const limiter = createPeerLimiter(() => now);
  assert.equal(limiter.limitedMs('buyer'), undefined);
  assert.equal(answered(limiter, 'buyer', false), 30);
  now = 37_000;
  assert.equal(limiter.limitedMs('buyer'), 23_000);
  assert.equal(limiter.limitedMs('other'), undefined);
  now = TRANSPORT_LIMITS.rateWindowMs;
  assert.equal(limiter.limitedMs('buyer'), undefined);
  assert.equal(answered(limiter, 'buyer', false), 30);
});
