// Checks transport quota limiter cases: request debt survives reconnects and eviction, leases
// release once, and budgets reset only at rollover.
import assert from 'node:assert/strict';
import test from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { CONNECTION_FAMILIES } from '@gyblos/transport-iroh/constants';
import { createPeerLimiter } from '@gyblos/transport-iroh/limiter';

const SMALL_TOTAL = { ...TRANSPORT_LIMITS, globalRequestsPerWindow: 256 };
type Limiter = ReturnType<typeof createPeerLimiter>;

function request(limiter: Limiter, peer: string) {
  const release = limiter.enter(peer);
  if (!release) return false;
  release();
  return true;
}
function single(limiter: Limiter, peer: string) {
  const lease = limiter.register(peer, CONNECTION_FAMILIES.DATA);
  if (!lease) return false;
  const result = request(limiter, peer);
  lease();
  return result;
}
function consume(limiter: Limiter) {
  let total = 0;
  for (
    let index = 0;
    index <= TRANSPORT_LIMITS.globalRequestsPerWindow;
    index++
  ) {
    const peer = 'spender-' + index;
    const lease = limiter.register(peer, CONNECTION_FAMILIES.DATA);
    if (!lease) break;
    while (request(limiter, peer)) total++;
    lease();
  }
  return total;
}

void test('a connected partial grant cannot refill until its lease ends, even after capacity is released', () => {
  const limiter = createPeerLimiter(() => 0, SMALL_TOTAL);
  const spent = limiter.register('spent', CONNECTION_FAMILIES.DATA);
  assert.ok(spent);
  for (let index = 0; index < TRANSPORT_LIMITS.requestsPerWindow; index++)
    assert.ok(request(limiter, 'spent'));
  spent();
  const held: (() => void)[] = [];
  for (let index = 0; index < 7; index++) {
    const lease = limiter.register('held-' + index, CONNECTION_FAMILIES.DATA);
    assert.ok(lease);
    held.push(lease);
  }
  const partial = limiter.register('partial', CONNECTION_FAMILIES.DATA);
  assert.ok(partial);
  const granted =
    SMALL_TOTAL.globalRequestsPerWindow -
    TRANSPORT_LIMITS.requestsPerWindow * 8;
  for (let index = 0; index < granted; index++)
    assert.ok(request(limiter, 'partial'));
  held[0]!();
  assert.equal(
    limiter.enter('partial'),
    undefined,
    'An existing lease cannot refill its exhausted partial grant.',
  );
  partial();
  const returning = limiter.register('partial', CONNECTION_FAMILIES.DATA);
  assert.ok(returning);
  for (let index = granted; index < TRANSPORT_LIMITS.requestsPerWindow; index++)
    assert.ok(request(limiter, 'partial'));
  assert.equal(limiter.enter('partial'), undefined);
  returning();
  for (const release of held) release();
});
void test('nine free requests followed by disconnects preserve newcomer admission', () => {
  const limiter = createPeerLimiter(() => 0);
  for (let index = 0; index < 9; index++)
    assert.ok(single(limiter, 'free-' + index));
  const newcomer = limiter.register('newcomer', CONNECTION_FAMILIES.DATA);
  assert.ok(newcomer);
  for (let index = 0; index < TRANSPORT_LIMITS.requestsPerWindow; index++)
    assert.ok(request(limiter, 'newcomer'));
  assert.equal(request(limiter, 'newcomer'), false);
  newcomer();
  assert.ok(single(limiter, 'free-0'));
});
void test('255 actual requests leave one admission and the 256th exhausts the budget', () => {
  const limiter = createPeerLimiter(() => 0);
  for (
    let index = 0;
    index < TRANSPORT_LIMITS.globalRequestsPerWindow - 1;
    index++
  )
    assert.ok(single(limiter, 'peer-' + index));
  assert.ok(single(limiter, 'last'));
  assert.equal(
    limiter.register('over-budget', CONNECTION_FAMILIES.DATA),
    undefined,
  );
  assert.equal(limiter.enter('over-budget'), undefined);
});
void test('seven protected reservations plus 46 real admissions exhaust new capacity', () => {
  const limiter = createPeerLimiter(() => 0, SMALL_TOTAL);
  const leases: (() => void)[] = [];
  for (let index = 0; index < 7; index++) {
    const lease = limiter.register('held-' + index, CONNECTION_FAMILIES.DATA);
    assert.ok(lease);
    leases.push(lease);
  }
  assert.equal(consume(limiter), 46);
  assert.equal(
    limiter.register('newcomer', CONNECTION_FAMILIES.DATA),
    undefined,
  );
  leases[0]!();
  assert.ok(single(limiter, 'newcomer'));
  for (const lease of leases) lease();
});
for (const spent of [7, TRANSPORT_LIMITS.requestsPerWindow])
  void test(
    'LRU eviction and reconnect preserve identity debt=' + spent,
    () => {
      const limiter = createPeerLimiter(() => 0);
      const lease = limiter.register('known', CONNECTION_FAMILIES.DATA);
      assert.ok(lease);
      for (let index = 0; index < spent; index++)
        assert.ok(request(limiter, 'known'));
      lease();
      for (let index = 0; index < TRANSPORT_LIMITS.maxPeers + 5; index++)
        assert.ok(single(limiter, 'churn-' + index));
      const next = limiter.register('known', CONNECTION_FAMILIES.DATA);
      if (spent === TRANSPORT_LIMITS.requestsPerWindow) {
        assert.equal(next, undefined);
        assert.equal(limiter.enter('known'), undefined);
      } else {
        assert.ok(next);
        let left = 0;
        while (request(limiter, 'known')) left++;
        assert.equal(left, TRANSPORT_LIMITS.requestsPerWindow - spent);
        next();
      }
    },
  );
void test('repeated same-identity reconnects never reset request debt', () => {
  const limiter = createPeerLimiter(() => 0);
  for (let index = 0; index < TRANSPORT_LIMITS.requestsPerWindow; index++)
    assert.ok(single(limiter, 'known'));
  assert.equal(limiter.register('known', CONNECTION_FAMILIES.DATA), undefined);
  assert.ok(single(limiter, 'different'));
});
void test('connected and active ownership remain protected when inactive grace is reclaimed', () => {
  const limiter = createPeerLimiter(() => 0);
  const lease = limiter.register('active', CONNECTION_FAMILIES.DATA);
  assert.ok(lease);
  const active = limiter.enter('active');
  assert.ok(active);
  lease();
  assert.equal(
    consume(limiter),
    TRANSPORT_LIMITS.globalRequestsPerWindow -
      TRANSPORT_LIMITS.requestsPerWindow,
  );
  const returning = limiter.register('active', CONNECTION_FAMILIES.DATA);
  assert.ok(returning);
  assert.equal(limiter.enter('active'), undefined);
  active();
  let left = 0;
  while (request(limiter, 'active')) left++;
  assert.equal(left, TRANSPORT_LIMITS.requestsPerWindow - 1);
  returning();
});
void test('late duplicate lease release cannot discard the reconnected reservation', () => {
  const limiter = createPeerLimiter(() => 0);
  const first = limiter.register('known', CONNECTION_FAMILIES.DATA);
  assert.ok(first);
  assert.ok(request(limiter, 'known'));
  first();
  const second = limiter.register('known', CONNECTION_FAMILIES.DATA);
  assert.ok(second);
  first();
  first();
  assert.equal(
    consume(limiter),
    TRANSPORT_LIMITS.globalRequestsPerWindow -
      TRANSPORT_LIMITS.requestsPerWindow,
  );
  let left = 0;
  while (request(limiter, 'known')) left++;
  assert.equal(left, TRANSPORT_LIMITS.requestsPerWindow - 1);
  second();
});
void test('zero-work connection churn returns unused quota without erasing consumed debt', () => {
  const limiter = createPeerLimiter(() => 0);
  for (let index = 0; index < TRANSPORT_LIMITS.maxPeers * 4; index++) {
    const lease = limiter.register('empty-' + index, CONNECTION_FAMILIES.DATA);
    assert.ok(lease);
    lease();
    lease();
  }
  assert.equal(consume(limiter), TRANSPORT_LIMITS.globalRequestsPerWindow);
});
void test('rollover resets request debt while preserving an old in-flight operation', () => {
  let time = 0;
  const limiter = createPeerLimiter(() => time);
  const lease = limiter.register('active', CONNECTION_FAMILIES.DATA);
  assert.ok(lease);
  const active = limiter.enter('active');
  assert.ok(active);
  lease();
  time = TRANSPORT_LIMITS.rateWindowMs;
  const next = limiter.register('active', CONNECTION_FAMILIES.DATA);
  assert.ok(next);
  assert.equal(limiter.enter('active'), undefined);
  active();
  assert.ok(request(limiter, 'active'));
  next();
});
void test('actual budget exhaustion denies a known disconnected peer until rollover', () => {
  let time = 0;
  const limiter = createPeerLimiter(() => time);
  assert.ok(single(limiter, 'known'));
  assert.equal(consume(limiter), TRANSPORT_LIMITS.globalRequestsPerWindow - 1);
  assert.equal(limiter.register('known', CONNECTION_FAMILIES.DATA), undefined);
  time = TRANSPORT_LIMITS.rateWindowMs;
  assert.ok(single(limiter, 'known'));
});
void test('origin concurrency and duplicate releases remain bounded independently of quota', () => {
  const limiter = createPeerLimiter(() => 0);
  const one = limiter.register('one', CONNECTION_FAMILIES.DATA);
  const two = limiter.register('two', CONNECTION_FAMILIES.DATA);
  const three = limiter.register('three', CONNECTION_FAMILIES.DATA);
  assert.ok(one);
  assert.ok(two);
  assert.ok(three);
  const first = limiter.enter('one');
  const second = limiter.enter('two');
  assert.ok(first);
  assert.ok(second);
  assert.equal(limiter.enter('one'), undefined);
  assert.equal(limiter.enter('three'), undefined);
  first();
  first();
  assert.ok(request(limiter, 'three'));
  second();
  one();
  two();
  three();
});

void test('control queries and receipts do not count as requests, so each free request costs one', () => {
  const limiter = createPeerLimiter(() => 0);
  const control = limiter.register('buyer', CONNECTION_FAMILIES.CONTROL);
  const data = limiter.register('buyer', CONNECTION_FAMILIES.DATA);
  assert.ok(control && data);
  let served = 0;
  for (let index = 0; index < TRANSPORT_LIMITS.requestsPerWindow * 2; index++) {
    // Catalog, presence and quote before the execution, and two receipt calls after it.
    for (let query = 0; query < 3; query++) {
      const release = limiter.enterControl();
      assert.ok(release, `query ${query} of request ${index}`);
      release();
    }
    if (!request(limiter, 'buyer')) break;
    served++;
    for (let receipt = 0; receipt < 2; receipt++) {
      const release = limiter.enterControl();
      assert.ok(release);
      release();
    }
  }
  assert.equal(served, TRANSPORT_LIMITS.requestsPerWindow);
  control();
  data();
});

void test('control queries never wait on a running request, and never hold its slot', () => {
  const limiter = createPeerLimiter(() => 0);
  assert.ok(limiter.register('one', CONNECTION_FAMILIES.DATA));
  const running = limiter.enter('one');
  assert.ok(running);
  // A receipt or the next quote while the answer is still finishing.
  const query = limiter.enterControl();
  assert.ok(query);
  query();
  // The buyer still has its one request in flight, no more.
  assert.equal(limiter.enter('one'), undefined);
  running();
  assert.ok(limiter.enter('one'));
});

void test('a refused question of a new minute never gives back one already paid', () => {
  let now = 0;
  const limiter = createPeerLimiter(() => now);
  const quote = limiter.register('buyer', CONNECTION_FAMILIES.CONTROL);
  const data = limiter.registerQuery('buyer', CONNECTION_FAMILIES.DATA);
  const slot = limiter.enterQuery('buyer');
  assert.ok(quote && data && slot);
  assert.ok(limiter.consume('buyer'));
  now += TRANSPORT_LIMITS.rateWindowMs;
  assert.ok(limiter.consume('buyer'));
  limiter.delivered('buyer');
  limiter.restore('buyer');
  let unpaid = 0;
  while (
    unpaid <= TRANSPORT_LIMITS.requestsPerWindow &&
    limiter.consume('buyer')
  )
    unpaid++;
  assert.equal(unpaid, TRANSPORT_LIMITS.requestsPerWindow);
});
