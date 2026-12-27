import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { desktopLogin } from '@gyblos/buyer/desktop-login';
import { renewBuyerSession } from '@gyblos/buyer/profile-login';
import { buyerProfile } from '@gyblos/buyer/profile-session';
import { sessionAccess } from '@gyblos/buyer/session-access';
import {
  LOGIN_STATE as S,
  type LoginState,
} from '@gyblos/config/desktop-login';
import { loginSession } from '@gyblos/desktop/login-model';
import {
  BUYER_AUTH_ERRORS,
  issueBuyerAccess,
  BUYER_AUTH_LIMITS as LIMIT,
} from '@gyblos/protocol/buyer-auth';

import { batchDeferred } from './support/batch-deferred';
import { session } from './support/buyer-session';
import { PUBLIC_TEST_NOW, publicFixture } from './support/public-records';

async function setup(t: TestContext, lag = 0, refusal?: string) {
  const root = await mkdtemp(join(tmpdir(), 'refresh-clock-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'buyer'), { mode: 0o700 });
  const issuer = publicFixture();
  const key = { kid: 'test', publicKey: issuer.catalog.nodeId };
  const node = 'ab'.repeat(32);
  const now = PUBLIC_TEST_NOW - lag;
  t.mock.timers.enable({ apis: ['Date'], now });
  const open = () => buyerProfile({ GYBLOS_HOME: root }, node, [key]);
  const profile = open();
  const issue = (time: number) =>
    issueBuyerAccess(key.kid, node, time, issuer.signer);
  const start = now - (lag ? 255000 : 241000);
  const prior = {
    ...session,
    ...(await issue(start)),
    refreshExpiresAt: start + LIMIT.refreshMs,
  };
  const next = {
    ...session,
    ...(await issue(PUBLIC_TEST_NOW + 43)),
    refreshToken: 'cd'.repeat(32),
    refreshExpiresAt: PUBLIC_TEST_NOW + 43 + LIMIT.refreshMs,
  };
  await profile.login(prior, true);
  const states: LoginState[] = [];
  const calls: string[] = [];
  const desktop = open();
  const login = desktopLogin({
    otherProfile: async () => undefined,
    profile: desktop,
    nodeId: node,
    now: Date.now,
    wait: async () => {},
    publish: (state) => states.push(state),
    request: async (route) => {
      calls.push(route);
      if (refusal && calls.length === 1) throw new Error(refusal);
      return next;
    },
  });
  await login.restore();
  assert.equal(states.at(-1)?.phase, S.ACTIVE);
  return { login, states, profile, desktop, open, prior, next, calls, issue };
}

void test('a lagging profile persists a rotation without relaxing either refresh bound', async (t) => {
  const { profile, open, prior, next } = await setup(t, 169);
  await renewBuyerSession(profile, async () => next, prior.refreshToken);
  assert.deepEqual((await open().read())?.session, next);
  for (const refreshExpiresAt of [
    Date.now(),
    PUBLIC_TEST_NOW + LIMIT.refreshMs + LIMIT.msPerSecond,
  ]) {
    await assert.rejects(profile.checked({ ...next, refreshExpiresAt }));
  }
});

void test('a lagging desktop accepts a rotated session within its existing timer limit', async (t) => {
  const { login, states, next, profile } = await setup(t, 169);
  await login.restore(true);
  assert.equal((await profile.read())?.session?.expiresAt, next.expiresAt);
  const bridge = loginSession({
    closed: () => false,
    observe: () => {},
    display: () => {},
    restart: () => assert.fail(),
    unlock: () => {},
    suspend: () => {},
    post: () => {},
  });
  t.after(() => bridge.clear());
  bridge.receive(states.at(-1));
  assert.equal(bridge.read().phase, S.ACTIVE);
  assert.deepEqual(states.at(-1), {
    phase: S.ACTIVE,
    accountId: next.accountId,
    expiresAt: Date.now() + LIMIT.accessMs,
  });
});

for (const overlap of [false, true]) {
  void test(
    'desktop follows the buyer rotation without a second request, overlap=' +
      overlap,
    async (t) => {
      const { profile, desktop, login, states, calls, next } = await setup(t);
      const entered = batchDeferred<void>();
      const resume = batchDeferred<void>();
      const access = sessionAccess(profile, async () => {
        entered.resolve();
        await resume.promise;
        return next;
      });
      t.after(() => access.close());
      const renewing = access.refresh();
      await entered.promise;
      t.mock.timers.tick(14000);
      if (!overlap) {
        resume.resolve();
        await renewing;
      }
      const held = desktop.refreshInProgress;
      const probe = t.mock.method(desktop, 'refreshInProgress', async () => {
        const busy = await held();
        resume.resolve();
        return busy;
      });
      try {
        await login.restore(true);
      } finally {
        resume.resolve();
        await renewing;
      }
      if (overlap) assert.ok(probe.mock.callCount() > 0);
      assert.deepEqual(calls, []);
      assert.deepEqual(
        states.map((state) => state.phase),
        [S.ACTIVE, S.ACTIVE],
      );
      assert.deepEqual(states.at(-1), {
        phase: S.ACTIVE,
        accountId: next.accountId,
        expiresAt: next.expiresAt,
      });
    },
  );
}

void test('desktop cannot adopt a replacement login as a competing rotation', async (t) => {
  const { login, states, desktop, profile, next } = await setup(t);
  t.mock.timers.tick(14000);
  t.mock.method(desktop, 'withRefresh', async () => {
    await profile.suspend();
    await profile.login(next, true);
    throw new Error('profile replaced');
  });
  await login.restore(true);
  assert.deepEqual(
    states.map((s) => s.phase),
    [S.ACTIVE, S.FAILED],
  );
});

for (const code of [
  BUYER_AUTH_ERRORS.UNAUTHORIZED,
  BUYER_AUTH_ERRORS.UNAVAILABLE,
]) {
  void test('desktop distinguishes refresh response ' + code, async (t) => {
    const { login, states, calls } = await setup(t, 0, code);
    t.mock.timers.tick(14000);
    await login.restore(true);
    assert.equal(calls.length, 1);
    assert.equal(
      states.at(-1)?.phase,
      code === BUYER_AUTH_ERRORS.UNAUTHORIZED ? S.OUT : S.FAILED,
    );
  });
}

void test('a profile keeps the unspent refresh token across an outage and renews after sleep', async (t) => {
  const { login, states, profile, next, prior, issue, calls } = await setup(
    t,
    0,
    BUYER_AUTH_ERRORS.UNAVAILABLE,
  );
  t.mock.timers.tick(14000);
  await login.restore(true);
  assert.equal(states.at(-1)?.phase, S.FAILED);
  assert.equal(
    (await profile.read())?.session?.refreshToken,
    prior.refreshToken,
  );
  t.mock.timers.tick(LIMIT.accessMs + 60000);
  await assert.rejects(profile.checked(prior));
  Object.assign(next, await issue(Date.now()), {
    refreshExpiresAt: Date.now() + LIMIT.refreshMs,
  });
  await login.restore(true);
  assert.equal(states.at(-1)?.phase, S.ACTIVE);
  assert.deepEqual((await profile.read())?.session, next);
  assert.equal(calls.length, 2);
});

void test('a refused refresh reports signed out even when the other profile is unreadable', async (t) => {
  const { desktop, prior, calls } = await setup(t);
  t.mock.timers.tick(14000);
  const states: LoginState[] = [];
  const login = desktopLogin({
    otherProfile: async () => {
      throw new SyntaxError('truncated sibling profile');
    },
    profile: desktop,
    nodeId: 'ab'.repeat(32),
    now: Date.now,
    wait: async () => {},
    publish: (state) => states.push(state),
    request: async () => {
      throw new Error(BUYER_AUTH_ERRORS.UNAUTHORIZED);
    },
  });
  await login.restore(true);
  assert.deepEqual(states, [{ phase: S.OUT }]);
  const saved = await desktop.read();
  assert.equal(saved?.session, undefined);
  assert.equal(saved?.accountId, prior.accountId);
  assert.deepEqual(calls, []);
});

void test('a rejected early refresh cannot unlock the next desktop process', async (t) => {
  const { login, open, prior } = await setup(
    t,
    0,
    BUYER_AUTH_ERRORS.UNAUTHORIZED,
  );
  t.mock.timers.tick(14000);
  assert.ok(prior.expiresAt > Date.now());
  await login.restore(true);
  const states: LoginState[] = [];
  const other = desktopLogin({
    otherProfile: async () => undefined,
    profile: open(),
    nodeId: 'ab'.repeat(32),
    now: Date.now,
    wait: async () => {},
    publish: (state) => states.push(state),
    request: async () => assert.fail(),
  });
  await other.restore();
  assert.deepEqual(
    states.map((s) => s.phase),
    [S.OUT],
  );
  assert.equal((await open().read())?.accountId, prior.accountId);
});

void test('rejection of a stale session cannot suspend a newer rotation', async (t) => {
  const { profile, desktop, login, prior, next, states } = await setup(t);
  t.mock.timers.tick(14000);
  t.mock.method(desktop, 'withRefresh', async () => {
    await profile.rotate(prior.refreshToken, next);
    throw new Error(BUYER_AUTH_ERRORS.UNAUTHORIZED);
  });
  await login.restore(true);
  assert.equal(states.at(-1)?.phase, S.ACTIVE);
  assert.deepEqual((await profile.read())?.session, next);
});

void test('a rotation between refusal and local suspension wins under the profile lock', async (t) => {
  const { profile, desktop, login, prior, next } = await setup(
    t,
    0,
    BUYER_AUTH_ERRORS.UNAUTHORIZED,
  );
  t.mock.timers.tick(14000);
  const suspend = desktop.suspend;
  t.mock.method(
    desktop,
    'suspend',
    async (...args: Parameters<typeof suspend>) => {
      await profile.rotate(prior.refreshToken, next);
      return suspend(...args);
    },
  );
  await login.restore(true);
  assert.deepEqual((await profile.read())?.session, next);
});
