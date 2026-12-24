import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import {
  LOGIN_ACTION as A,
  LOGIN_REFRESH_EARLY_MS,
  LOGIN_STATE as S,
  WELCOME_STATUS as W,
  type Welcome,
} from '@gyblos/config/desktop-login';
import { loginSession } from '@gyblos/desktop/login-model';
import { BUYER_AUTH_LIMITS } from '@gyblos/protocol/buyer-auth';

function setup(t: TestContext) {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: 1_800_000_000_000,
  });
  const events: string[] = [];
  const bridge = loginSession({
    closed: () => false,
    display: () => {},
    observe: () => {},
    post: (a) => events.push(a),
    unlock: () => events.push('unlock'),
    suspend: () => events.push('suspend'),
    restart: () => events.push('restart'),
  });
  t.after(() => bridge.clear());
  const fresh = () =>
    bridge.receive({
      phase: S.ACTIVE,
      accountId: '42',
      expiresAt: Date.now() + BUYER_AUTH_LIMITS.accessMs,
    });
  fresh();
  return { events, bridge, fresh };
}

void test('one failed refresh waits and recovers without restarting at the old expiry', (t) => {
  const { bridge, events, fresh } = setup(t);
  t.mock.timers.tick(BUYER_AUTH_LIMITS.accessMs - LOGIN_REFRESH_EARLY_MS);
  bridge.receive({ phase: S.FAILED });
  assert.deepEqual(events, ['unlock', A.REFRESH]);
  t.mock.timers.tick(10000);
  assert.deepEqual(events, ['unlock', A.REFRESH, A.REFRESH]);
  fresh();
  t.mock.timers.tick(LOGIN_REFRESH_EARLY_MS);
  assert.equal(bridge.read().phase, S.ACTIVE);
  assert.ok(!events.includes('restart'));
});

void test('overdue refresh and expiry timers after sleep send only one renewal', (t) => {
  const { bridge, events, fresh } = setup(t);
  t.mock.timers.tick(BUYER_AUTH_LIMITS.accessMs + 60000);
  assert.deepEqual(events, ['unlock', A.REFRESH]);
  assert.equal(bridge.read().phase, S.CHECK);
  fresh();
  assert.deepEqual(events, ['unlock', A.REFRESH]);
});

void test('resume checks wall time before delayed timers and keeps payments locked until renewal', (t) => {
  const { bridge, events, fresh } = setup(t);
  t.mock.timers.setTime(Date.now() + BUYER_AUTH_LIMITS.accessMs + 60000);
  assert.equal(bridge.authorized(), false);
  bridge.resume();
  bridge.resume();
  assert.deepEqual(events, ['unlock', A.REFRESH]);
  assert.equal(bridge.read().phase, S.CHECK);
  bridge.receive({ phase: S.FAILED });
  t.mock.timers.tick(10000);
  assert.equal(bridge.authorized(), false);
  assert.deepEqual(events, ['unlock', A.REFRESH, A.REFRESH]);
  fresh();
  assert.equal(bridge.authorized(), true);
  assert.equal(events.filter((e) => e === 'unlock').length, 1);
});

void test('server refusal ends the session and cancels retries', (t) => {
  const { bridge, events } = setup(t);
  t.mock.timers.tick(BUYER_AUTH_LIMITS.accessMs);
  bridge.receive({ phase: S.OUT });
  t.mock.timers.tick(BUYER_AUTH_LIMITS.accessMs);
  assert.deepEqual(events, ['unlock', A.REFRESH, 'restart']);
  assert.equal(bridge.authorized(), false);
});

void test('an already expired reply queued across sleep cannot strand the next renewal', (t) => {
  const { bridge, events, fresh } = setup(t);
  const deadline = Date.now() + BUYER_AUTH_LIMITS.accessMs;
  t.mock.timers.tick(BUYER_AUTH_LIMITS.accessMs - LOGIN_REFRESH_EARLY_MS);
  t.mock.timers.setTime(deadline + BUYER_AUTH_LIMITS.accessMs);
  bridge.resume();
  bridge.receive({ phase: S.ACTIVE, accountId: '42', expiresAt: deadline });
  assert.equal(bridge.authorized(), false);
  assert.deepEqual(events, ['unlock', A.REFRESH, A.REFRESH]);
  fresh();
  assert.equal(bridge.authorized(), true);
});

void test('the welcome credit counts as granted only while its last known status says so', (t) => {
  const { bridge, events } = setup(t);
  const day = 86_400_000;
  const active = (useUsdc: boolean, welcome?: Welcome) =>
    bridge.receive({
      phase: S.ACTIVE,
      accountId: '42',
      expiresAt: Date.now() + BUYER_AUTH_LIMITS.accessMs,
      useUsdc,
      ...(welcome && { welcome }),
    });
  const credit = (valueUsdMicros: number): Welcome => ({
    status: W.GRANTED,
    valueUsdMicros,
    expiresAt: Date.now() + day,
  });
  const reads = () => events.filter((item) => item === A.CREDIT_STATUS).length;
  active(true);
  assert.equal(reads(), 0);
  active(false);
  assert.equal(reads(), 1);
  assert.equal(bridge.creditGranted(), false);
  active(false, credit(5));
  assert.equal(reads(), 1);
  assert.equal(bridge.creditGranted(), true);
  active(false);
  assert.equal(bridge.creditGranted(), true);
  for (const status of [W.EXPIRED, W.UNAVAILABLE] as const) {
    active(false, credit(5));
    active(false, { status });
    assert.equal(bridge.creditGranted(), false);
  }
  active(false, credit(0));
  assert.equal(bridge.creditGranted(), false);
  active(false, credit(5));
  active(true);
  assert.equal(bridge.creditGranted(), false);
  active(false, credit(5));
  t.mock.timers.setTime(Date.now() + day);
  assert.equal(bridge.creditGranted(), false);
});
