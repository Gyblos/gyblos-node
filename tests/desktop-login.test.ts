import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { desktopLogin } from '@gyblos/buyer/desktop-login';
import { buyerProfile } from '@gyblos/buyer/profile-session';
import {
  LOGIN_ACTION as A,
  parseLoginState,
  LOGIN_STATE as S,
  type LoginState,
} from '@gyblos/config/desktop-login';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { allowedLoginAction, loginSession } from '@gyblos/desktop/login-model';
import { CREDIT_DEFAULTS } from '@gyblos/free-credits/constants';
import { BUYER_AUTH_ROUTES as R } from '@gyblos/protocol/buyer-auth';
import vector from '@gyblos/protocol/vectors/buyer-auth-v1.json' with { type: 'json' };

import { batchDeferred } from './support/batch-deferred';
import {
  deviceCode,
  eligibleCredit,
  grantedCredit,
  session,
} from './support/buyer-session';

async function fixture(
  t: TestContext,
  accountId = '42',
  sibling?: ReturnType<typeof buyerProfile>,
  onStatus?: (signal?: AbortSignal) => Promise<unknown>,
  claim: unknown = grantedCredit,
) {
  const root = await mkdtemp(join(tmpdir(), 'desktop-sign-in-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'buyer'), { mode: 0o700 });
  const profile = buyerProfile(
    { GYBLOS_HOME: root },
    vector.buyerNodeId,
    [vector.key],
    () => vector.now,
  );
  const states: LoginState[] = [];
  const calls: string[] = [];
  const login = desktopLogin({
    otherProfile: async () => sibling,
    profile,
    nodeId: vector.buyerNodeId,
    now: () => vector.now,
    wait: async () => {},
    request: async (route, body, signal) => {
      if (route === R.CREDIT_STATUS && onStatus) return onStatus(signal);
      calls.push(route);
      if (route === R.CREDIT_STATUS)
        return calls.includes(R.CREDIT_CLAIM) ? grantedCredit : eligibleCredit;
      if (route === R.CREDIT_CLAIM) return claim;
      if (route === R.START) return deviceCode;
      if (route === R.LOGOUT)
        return { revoked: true, ...(!('all' in body) && { unexpected: true }) };
      return { ...session, accountId };
    },
    publish: (s) => states.push(s),
  });
  const expect = async (phase: LoginState['phase']) => {
    for (let i = 0; i < 200 && states.at(-1)?.phase !== phase; i++)
      await new Promise((r) => setTimeout(r, 5));
    assert.equal(states.at(-1)?.phase, phase);
  };
  return { profile, states, calls, login, expect };
}
void test('Desktop stays locked until confirmation and exposes only public session fields', async (t) => {
  const f = await fixture(t);
  await f.login.restore();
  await f.expect(S.OUT);
  const pending = f.login.start();
  await f.expect(S.LINK);
  assert.equal(await f.profile.read(), undefined);
  assert.deepEqual(
    f.states.find((v) => v.phase === S.CODE),
    { phase: S.CODE, code: 'DEMO-1234' },
  );
  f.login.answer(true);
  await pending;
  await f.expect(S.ACTIVE);
  assert.deepEqual(f.states.at(-1), {
    phase: S.ACTIVE,
    accountId: '42',
    expiresAt: session.expiresAt,
  });
  assert.ok(!JSON.stringify(f.states).includes(session.refreshToken));
  await f.login.logout(true);
  await f.expect(S.OUT);
  assert.equal((await f.profile.read())?.session, undefined);
  assert.equal(f.calls.at(-1), R.LOGOUT);
});
void test('declining the first link revokes the issued session without claiming the profile', async (t) => {
  const f = await fixture(t);
  const pending = f.login.start();
  await f.expect(S.LINK);
  f.login.answer(false);
  await pending;
  await f.expect(S.OUT);
  assert.equal(await f.profile.read(), undefined);
  assert.equal(f.calls.at(-1), R.LOGOUT);
});
void test('a different GitHub account cannot unlock the saved profile', async (t) => {
  const f = await fixture(t, '43');
  await f.profile.login(session, true);
  await f.profile.suspend();
  await f.login.start();
  await f.expect(S.MISMATCH);
  assert.equal((await f.profile.read())?.accountId, '42');
  assert.equal(f.calls.at(-1), R.LOGOUT);
});
void test('a later invalid profile read cannot replace the verified desktop credential', async (t) => {
  const f = await fixture(t);
  const read = f.profile.read;
  t.mock.method(f.profile, 'read', async () => {
    const saved = await read();
    if (!saved?.session) return saved;
    return { ...saved, session: { ...saved.session, accessToken: 'invalid' } };
  });
  const pending = f.login.start();
  await f.expect(S.LINK);
  f.login.answer(true);
  await pending;
  assert.equal(f.states.at(-1)?.phase, S.FAILED);
});

async function host(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: vector.now });
  const events: string[] = [];
  const bridge = loginSession({
    closed: () => false,
    observe: () => {},
    display: () => {},
    restart: () => events.push('restart'),
    unlock: () => events.push('unlock'),
    suspend: () => events.push('suspend'),
    post: (action) => events.push(action),
  });
  t.after(() => bridge.clear());
  bridge.receive({
    phase: S.ACTIVE,
    accountId: '42',
    expiresAt: vector.now + 50000,
  });
  t.mock.timers.tick(5000);
  return { bridge, events };
}
void test('logout stops the buyer before requesting remote revocation', async (t) => {
  const { bridge, events } = await host(t);
  bridge.send(A.LOGOUT);
  assert.deepEqual(events.slice(-2), ['suspend', A.LOGOUT]);
});
void test('refresh failure and expiry cannot interrupt queued sign-out', async (t) => {
  const { bridge, events } = await host(t);
  bridge.send(A.ALL);
  bridge.receive({ phase: S.FAILED });
  t.mock.timers.tick(46000);
  assert.ok(!events.includes('restart'));
  bridge.receive({ phase: S.OUT });
  assert.equal(events.at(-1), 'restart');
});
void test('an early refresh outage never restarts a still valid session', async (t) => {
  const { bridge, events } = await host(t);
  bridge.receive({ phase: S.FAILED });
  assert.ok(!events.includes('restart'));
  t.mock.timers.tick(45000);
  assert.ok(!events.includes('restart'));
});
void test('invalid login worker output stops buyer access before reporting the failure', async (t) => {
  const { bridge, events } = await host(t);
  assert.throws(() => bridge.receive({ phase: 'invalid' }));
  assert.equal(events.at(-1), 'suspend');
  t.mock.timers.tick(50000);
  assert.ok(!events.includes('restart'));
});
void test('only native Help can enter recovery and it cannot unlock the buyer', async (t) => {
  const recovery = t.mock.fn(() => SOLANA_NETWORKS.MAINNET);
  const unlock = t.mock.fn();
  const bridge = loginSession({
    closed: () => false,
    observe: () => {},
    display: () => {},
    restart: () => {},
    suspend: () => {},
    post: () => {},
    unlock,
  });
  t.after(() => bridge.clear());
  bridge.receive({ phase: S.OUT });
  assert.equal(allowedLoginAction(bridge.read(), 'recovery'), false);
  assert.equal(bridge.recover(recovery), true);
  assert.equal(bridge.read().phase, S.RECOVERY);
  assert.equal(bridge.recover(recovery), false);
  for (const action of Object.values(A))
    assert.equal(
      allowedLoginAction(bridge.read(), action),
      action === A.RETURN,
    );
  bridge.receive({
    phase: S.ACTIVE,
    accountId: '42',
    expiresAt: Date.now() + 300000,
  });
  assert.equal(unlock.mock.callCount(), 0);
  assert.equal(recovery.mock.callCount(), 1);
  assert.equal(bridge.read().phase, S.RECOVERY);
});
void test('Help cannot open another buyer over a verified session', async (t) => {
  const { bridge } = await host(t);
  assert.equal(
    bridge.recover(() => assert.fail()),
    false,
  );
});
void test('Desktop rejects an account linked to a different user on the other network', async (t) => {
  const other = await fixture(t);
  await other.profile.login({ ...session, accountId: '99' }, true);
  const f = await fixture(t, '42', other.profile);
  const pending = f.login.start();
  await f.expect(S.LINK);
  f.login.answer(true);
  await pending;
  assert.equal(f.states.at(-1)?.phase, S.MISMATCH);
  assert.equal(await f.profile.read(), undefined);
  assert.equal(f.calls.at(-1), R.LOGOUT);
});

void test('signing out here suspends both local networks', async (t) => {
  const other = await fixture(t);
  const f = await fixture(t, '42', other.profile);
  await f.profile.login(session, true);
  await other.profile.login(session, true);
  await f.login.logout(false);
  assert.equal((await f.profile.read())?.session, undefined);
  assert.equal((await other.profile.read())?.session, undefined);
  assert.deepEqual(f.calls, [R.LOGOUT, R.LOGOUT]);
});

void test('global logout succeeds when the other network has a role but no login', async (t) => {
  const other = await fixture(t);
  const f = await fixture(t, '42', other.profile);
  await f.profile.login(session, true);
  await f.login.logout(true);
  assert.equal(f.states.at(-1)?.phase, S.OUT);
  assert.equal(await other.profile.read(), undefined);
  assert.deepEqual(f.calls, [R.LOGOUT]);
});

void test('an unreadable sibling blocks login but leaves native recovery and retry available', async (t) => {
  const other = await fixture(t);
  const f = await fixture(t, '42', other.profile);
  await f.profile.login(session, true);
  const read = t.mock.method(other.profile, 'read', async () => {
    throw new SyntaxError('truncated sibling profile');
  });
  await f.login.restore();
  assert.deepEqual([...f.states], [{ phase: S.FAILED }]);
  const bridge = loginSession({
    closed: () => false,
    observe: () => {},
    display: () => {},
    restart: () => {},
    suspend: () => {},
    post: () => {},
    unlock: () => assert.fail(),
  });
  t.after(() => bridge.clear());
  bridge.receive(f.states[0]!);
  assert.equal(
    bridge.recover(() => SOLANA_NETWORKS.MAINNET),
    true,
  );
  await f.login.start();
  assert.equal(f.states.at(-1)?.phase, S.FAILED);
  assert.deepEqual(f.calls, []);
  read.mock.restore();
  await other.profile.login({ ...session, accountId: '99' }, true);
  await f.login.start();
  assert.equal(f.states.at(-1)?.phase, S.MISMATCH);
  assert.ok(!f.states.some((s) => s.phase === S.ACTIVE));
});

void test('Billing reads without claiming and never exposes a grant through desktop IPC', async (t) => {
  const states = [eligibleCredit, { status: 'full' }, { status: 'other' }];
  for (const status of states) {
    let late = false;
    const read = async () => (late ? grantedCredit : status);
    const denied = await fixture(t, '42', undefined, read, null);
    await denied.profile.login(session, true);
    await denied.login.welcome(true);
    await denied.login.welcome(false);
    assert.equal((await denied.profile.read())?.useUsdc, false);
    const view = parseLoginState(denied.states.at(-1));
    assert.ok(allowedLoginAction(view, A.CREDIT_USDC));
    await denied.login.welcome(false, true);
    late = true;
    await denied.login.welcome(false);
    assert.equal((await denied.profile.read())?.useUsdc, true);
  }
  const f = await fixture(t);
  await f.profile.login(session, true);
  await f.login.restore();
  await f.login.welcome(false);
  assert.equal(f.calls.at(-1), R.CREDIT_STATUS);
  assert.ok(!f.calls.includes(R.CREDIT_CLAIM));
  await f.login.welcome(true);
  assert.equal((await f.profile.read())?.useUsdc, false);
  assert.equal(f.calls.at(-1), R.CREDIT_CLAIM);
  assert.deepEqual(parseLoginState(f.states.at(-1)), {
    phase: S.ACTIVE,
    accountId: '42',
    expiresAt: session.expiresAt,
    useUsdc: false,
    welcome: {
      status: 'granted',
      valueUsdMicros: 9000000,
      expiresAt: vector.now + 86400000,
    },
  });
  assert.ok(!JSON.stringify(f.states).includes('hidden-canary'));
  await f.login.restore();
  const restored = parseLoginState(f.states.at(-1));
  assert.ok(restored.phase === S.ACTIVE && restored.useUsdc === false);
  await f.login.welcome(false, true);
  assert.equal((await f.profile.read())?.useUsdc, true);
  await f.profile.suspend();
  await f.profile.login(session, true);
  assert.equal((await f.profile.read())?.useUsdc, true);
});
void test('Billing offers Claim only for the amount and days the credit service grants by default', async (t) => {
  const { grantValueUsdMicros, grantTtlDays } = CREDIT_DEFAULTS;
  for (const [valueUsdMicros, status] of [
    [grantValueUsdMicros, 'eligible'],
    [grantValueUsdMicros * 2, 'unavailable'],
  ] as const) {
    const f = await fixture(t, '42', undefined, async () => ({
      status: 'eligible',
      valueUsdMicros,
      grantTtlDays,
    }));
    await f.profile.login(session, true);
    await f.login.welcome(false);
    const state = parseLoginState(f.states.at(-1));
    assert.ok(state.phase === S.ACTIVE);
    assert.deepEqual(state.welcome, { status });
  }
});
void test('Billing actions keep access active and duplicate Claim clicks never queue a second claim', async (t) => {
  const { bridge, events } = await host(t);
  assert.equal(allowedLoginAction(bridge.read(), A.CREDIT_CLAIM), false);
  bridge.send(A.CREDIT_STATUS);
  assert.equal(bridge.read().phase, S.ACTIVE);
  bridge.receive({
    phase: S.ACTIVE,
    accountId: '42',
    expiresAt: vector.now + 50000,
    welcome: { status: 'eligible' },
  });
  assert.ok(allowedLoginAction(bridge.read(), A.CREDIT_CLAIM));
  bridge.send(A.CREDIT_CLAIM);
  bridge.send(A.CREDIT_CLAIM);
  assert.equal(events.filter((event) => event === A.CREDIT_CLAIM).length, 1);
  assert.equal(bridge.read().phase, S.ACTIVE);
  assert.ok(!events.includes('suspend'));
});

void test('a stalled balance check cannot delay sign-out or restore a signed-out profile', async (t) => {
  const started = batchDeferred<AbortSignal | undefined>();
  const stalled = batchDeferred<void>();
  const stall = t.mock.fn((signal?: AbortSignal) => {
    started.resolve(signal);
    return stalled.promise;
  });
  const f = await fixture(t, '42', undefined, stall);
  await f.profile.login(session, true);
  await f.login.restore();
  const pending = f.login.welcome(false);
  const blocked = await started.promise;
  const next = f.login.welcome(false);
  await f.login.logout(false);
  stalled.resolve();
  await Promise.all([pending, next]);
  assert.equal(f.states.at(-1)?.phase, S.OUT);
  assert.ok(blocked?.aborted);
  assert.equal(stall.mock.callCount(), 1);
  assert.equal((await f.profile.read())?.session, undefined);
});
