// Mixed-session connection and concurrency leases do not reserve or reset inference quota.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  buildBatchExecutionRequest,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { windowLaunch } from '@gyblos/transport-iroh/batch-quota';
import { CONNECTION_FAMILIES } from '@gyblos/transport-iroh/constants';
import { createPeerLimiter } from '@gyblos/transport-iroh/limiter';

import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';

void test('session reconnect permits administration after quota without resetting execution debt', () => {
  const limits = {
    ...TRANSPORT_LIMITS,
    requestsPerWindow: 1,
    globalRequestsPerWindow: 1,
  };
  const limiter = createPeerLimiter(() => 0, limits);
  const connection = limiter.registerQuery('buyer', CONNECTION_FAMILIES.DATA);
  assert.ok(connection);
  assert.equal(
    limiter.consume('buyer'),
    false,
    'No concurrency lease is held.',
  );
  const execution = limiter.enterQuery('buyer');
  assert.ok(execution);
  assert.equal(limiter.consume('buyer'), true);
  assert.equal(limiter.consume('buyer'), false);
  assert.equal(limiter.enterQuery('buyer'), undefined);
  execution();
  connection();
  const reconnect = limiter.registerQuery('buyer', CONNECTION_FAMILIES.DATA);
  assert.ok(reconnect);
  const management = limiter.enterQuery('buyer');
  assert.ok(management);
  assert.equal(
    limiter.consume('buyer'),
    false,
    'Reconnect cannot erase quota.',
  );
  management();
  management();
  reconnect();
  assert.equal(
    limiter.enter('new-buyer'),
    undefined,
    'Global inference budget is still spent.',
  );
});

void test('session-only connections reserve no execution allowance, including on rollover', () => {
  let now = 0;
  const limits = {
    ...TRANSPORT_LIMITS,
    requestsPerWindow: 1,
    globalRequestsPerWindow: 1,
  };
  const limiter = createPeerLimiter(() => now, limits);
  const session = limiter.registerQuery('idle', CONNECTION_FAMILIES.DATA);
  assert.ok(session);
  for (let index = 0; index < 2; index++) {
    const execution = limiter.enter('other');
    assert.ok(
      execution,
      'An idle management connection must not reserve the global allowance.',
    );
    execution();
    const query = limiter.enterQuery('idle');
    assert.ok(query);
    assert.equal(limiter.consume('idle'), false);
    query();
    now += limits.rateWindowMs;
  }
  session();
});

void test('mixed sessions share data-family connections, peer tables and global concurrency', () => {
  const limits = { ...TRANSPORT_LIMITS, maxPeers: 2 };
  const limiter = createPeerLimiter(() => 0, limits);
  const one = limiter.registerQuery('one', CONNECTION_FAMILIES.DATA);
  const two = limiter.registerQuery('two', CONNECTION_FAMILIES.DATA);
  assert.ok(one && two);
  assert.equal(
    limiter.registerQuery('one', CONNECTION_FAMILIES.DATA),
    undefined,
  );
  assert.equal(limiter.register('one', CONNECTION_FAMILIES.DATA), undefined);
  assert.equal(
    limiter.registerQuery('three', CONNECTION_FAMILIES.DATA),
    undefined,
  );
  const first = limiter.enterQuery('one');
  const second = limiter.enter('two');
  assert.ok(first && second);
  assert.equal(limiter.enterQuery('three'), undefined);
  assert.equal(limiter.enter('one'), undefined);
  assert.equal(
    limiter.consume('one'),
    true,
    'Promotion must not require a third slot.',
  );
  first();
  first();
  second();
  one();
  two();
  assert.ok(limiter.registerQuery('three', CONNECTION_FAMILIES.DATA));
});

void test('session eviction retains consumed identity debt and cancellation releases capacity once', () => {
  const limits = { ...TRANSPORT_LIMITS, maxPeers: 1, requestsPerWindow: 1 };
  const limiter = createPeerLimiter(() => 0, limits);
  const connection = limiter.registerQuery('buyer', CONNECTION_FAMILIES.DATA);
  const execution = limiter.enterQuery('buyer');
  assert.ok(connection && execution);
  assert.equal(limiter.consume('buyer'), true);
  connection();
  assert.equal(
    limiter.registerQuery('other', CONNECTION_FAMILIES.DATA),
    undefined,
  );
  execution();
  execution();
  const other = limiter.registerQuery('other', CONNECTION_FAMILIES.DATA);
  assert.ok(other);
  other();
  const reconnect = limiter.registerQuery('buyer', CONNECTION_FAMILIES.DATA);
  const query = limiter.enterQuery('buyer');
  assert.ok(reconnect && query);
  assert.equal(limiter.consume('buyer'), false);
  query();
  reconnect();
});

void test('C03 funded frames share a bounded per-peer and global budget across reconnects', () => {
  let now = 0;
  const limits = {
    ...TRANSPORT_LIMITS,
    paidRequestsPerWindow: 4,
    globalRequestsPerWindow: 5,
  };
  const limiter = createPeerLimiter(() => now, limits);
  const take = (peer: string, n: number) => {
    for (let i = 0; i < n; i++) assert.ok(limiter.windowFrame(peer, 2));
    assert.equal(limiter.windowFrame(peer, 2), undefined);
  };
  assert.equal(limiter.windowFrame('buyer', 2), undefined);
  const first = limiter.enterQuery('buyer');
  assert.ok(first);
  take('buyer', 6);
  first();
  const second = limiter.enterQuery('buyer');
  assert.ok(second);
  assert.equal(limiter.windowFrame('buyer', 2), undefined);
  for (let i = 0; i < 3; i++) {
    assert.equal(limiter.consume('buyer'), true);
    limiter.delivered('buyer');
    take('buyer', i < 2 ? 3 : 0);
  }
  const other = limiter.enterQuery('other');
  assert.ok(other);
  take('other', 3);
  assert.equal(limiter.consume('other'), true);
  now = limits.rateWindowMs;
  take('buyer', 6);
  take('other', 6);
  other();
  second();
});

void test('C03 a window handoff preserves the requested peer width and wakes on a single release', async () => {
  const limiter = createPeerLimiter();
  const controller = new AbortController();
  const one = await limiter.waitQuery('buyer', controller.signal, 2);
  const two = await limiter.waitQuery('buyer', controller.signal, 2);
  assert.ok(one && two);
  const waiting = limiter.waitQuery('buyer', controller.signal, 2);
  one();
  controller.abort();
  const three = await waiting;
  assert.ok(three);
  three();
  two();
});

void test('C03 only the current channel and a matching signed window can use a launch frame', async (t) => {
  const f = await sessionRig({ maxInFlight: 8 });
  t.after(f.dispose);
  const offers = await batchOfferFixture(f.terms, f.owner, f.now);
  const channelId = '1'.repeat(32);
  const current = { channelId, terms: f.terms, width: 8 };
  const base = {
    version: BATCH_CHANNEL.version,
    requestId: '34'.repeat(16),
  } as const;
  assert.equal(windowLaunch(current, channelId), false);
  assert.equal(
    windowLaunch(current, channelId, {
      ...base,
      method: BATCH_METHODS.SNAPSHOT,
      params: { channelId },
    }),
    false,
  );
  for (const width of [undefined, 4, 8]) {
    const quote = await offers.quote(1, width ? { blockWindow: width } : {});
    const params = { quote, terms: f.terms, payload: 'synthetic' };
    const open: BatchChannelRequest = {
      ...base,
      method: BATCH_METHODS.OPEN,
      params,
    };
    const prepare: BatchChannelRequest = {
      ...base,
      method: BATCH_METHODS.PREPARE,
      params: { quote, terms: f.terms },
    };
    const execute: BatchChannelRequest = {
      ...base,
      method: BATCH_METHODS.EXECUTE,
      params: buildBatchExecutionRequest(channelId, quote, offers.input),
    };
    for (const request of [prepare, open, execute]) {
      assert.equal(windowLaunch(current, channelId, request), width === 8);
      assert.equal(windowLaunch(undefined, channelId, request), false);
      assert.equal(windowLaunch(current, '2'.repeat(32), request), false);
    }
    assert.equal(
      windowLaunch(current, channelId, {
        ...open,
        params: { ...params, terms: { ...f.terms, depositAtomic: '1' } },
      }),
      false,
    );
    assert.equal(
      windowLaunch(current, channelId, {
        ...execute,
        params: { ...execute.params, channelId: '2'.repeat(32) },
      }),
      false,
    );
  }
});
void test('C03 a funded frame charged to control returns once and never refunds the next window', () => {
  let now = 0;
  const limiter = createPeerLimiter(() => now);
  const release = limiter.enterQuery('buyer');
  assert.ok(release);
  const credit = limiter.windowFrame('buyer', 2);
  assert.ok(credit);
  for (let i = 0; i < 5; i++) assert.ok(limiter.windowFrame('buyer', 2));
  assert.ok(!limiter.windowFrame('buyer', 2));
  credit();
  credit();
  const old = limiter.windowFrame('buyer', 2);
  assert.ok(old);
  assert.ok(!limiter.windowFrame('buyer', 2));
  now = TRANSPORT_LIMITS.rateWindowMs;
  for (let i = 0; i < 6; i++) assert.ok(limiter.windowFrame('buyer', 2));
  old();
  assert.ok(!limiter.windowFrame('buyer', 2));
  release();
});
