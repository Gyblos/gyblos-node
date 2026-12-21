import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import type { SessionRequest } from '@gyblos/buyer/profile-login';
import { buyerProfile } from '@gyblos/buyer/profile-session';
import {
  BUYER_AUTH_ERRORS as ERROR,
  BUYER_AUTH_ROUTES as ROUTE,
  BUYER_AUTH_STATUS as STATUS,
} from '@gyblos/protocol/buyer-auth';
import vector from '@gyblos/protocol/vectors/buyer-auth-v1.json' with { type: 'json' };

import { session } from './support/buyer-session';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'buyer-retry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'buyer'), { mode: 0o700 });
  const profile = buyerProfile(
    { GYBLOS_HOME: root },
    vector.buyerNodeId,
    [vector.key],
    () => vector.now,
  );
  return { profile };
}

const pending = {
  deviceToken: 'cd'.repeat(32),
  verificationUri: 'https://github.com/login/device',
  userCode: 'ABCD-1234',
  interval: 5,
  expiresIn: 900,
};

function scripted(replies: unknown[]) {
  const routes: string[] = [];
  const request: SessionRequest = async (route) => {
    routes.push(route);
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { request, routes };
}

function clock(start: number) {
  let time = start;
  const waits: number[] = [];
  return {
    waits,
    now: () => time,
    ui: {
      now: () => time,
      wait: async (ms: number) => {
        waits.push(ms);
        time += ms;
      },
      display: () => undefined,
      confirm: async () => true,
    },
  };
}

for (const code of [ERROR.UNAVAILABLE, ERROR.RATE_LIMITED]) {
  void test(`a transient ${code} during COMPLETE keeps polling until the account is linked`, async (t) => {
    const { profile } = await fixture(t);
    const { buyerSignIn } = await import('@gyblos/buyer/profile-login');
    const script = scripted([pending, new Error(code), session]);
    const accountId = await buyerSignIn(
      profile,
      vector.buyerNodeId,
      script.request,
      clock(vector.now).ui,
    );
    assert.equal(accountId, '42');
    assert.deepEqual(script.routes, [
      ROUTE.START,
      ROUTE.COMPLETE,
      ROUTE.COMPLETE,
    ]);
    assert.equal((await profile.read())?.accountId, '42');
  });
}

for (const code of [
  ERROR.DENIED,
  ERROR.EXPIRED,
  ERROR.UNAUTHORIZED,
  ERROR.INVALID,
]) {
  void test(`${code} during COMPLETE ends the sign-in without another poll`, async (t) => {
    const { profile } = await fixture(t);
    const { buyerSignIn } = await import('@gyblos/buyer/profile-login');
    const script = scripted([pending, new Error(code), session]);
    await assert.rejects(
      buyerSignIn(
        profile,
        vector.buyerNodeId,
        script.request,
        clock(vector.now).ui,
      ),
      { message: code },
    );
    assert.deepEqual(script.routes, [ROUTE.START, ROUTE.COMPLETE]);
    assert.equal(await profile.read(), undefined);
  });
}

void test('an unknown COMPLETE failure ends the sign-in without another poll', async (t) => {
  const { profile } = await fixture(t);
  const { buyerSignIn } = await import('@gyblos/buyer/profile-login');
  const script = scripted([pending, new Error('synthetic-unknown-failure')]);
  await assert.rejects(
    buyerSignIn(
      profile,
      vector.buyerNodeId,
      script.request,
      clock(vector.now).ui,
    ),
    { message: 'synthetic-unknown-failure' },
  );
  assert.deepEqual(script.routes, [ROUTE.START, ROUTE.COMPLETE]);
});

void test('transient COMPLETE failures back off within bounds until the device code deadline', async (t) => {
  const { profile } = await fixture(t);
  const { buyerSignIn } = await import('@gyblos/buyer/profile-login');
  const script = scripted([pending]);
  const request: SessionRequest = async (route, body) => {
    if (route === ROUTE.START) return script.request(route, body);
    script.routes.push(route);
    throw new Error(ERROR.UNAVAILABLE);
  };
  const time = clock(vector.now);
  await assert.rejects(
    buyerSignIn(profile, vector.buyerNodeId, request, time.ui),
    { message: 'Device code expired.' },
  );
  assert.equal(
    script.routes.filter((route) => route === ROUTE.COMPLETE).length,
    time.waits.length,
  );
  assert.deepEqual(time.waits.slice(0, 4), [5000, 10000, 20000, 30000]);
  assert.ok(time.waits.every((ms) => ms <= 30000));
  assert.ok(time.now() <= vector.now + pending.expiresIn * 1000);
});

for (const code of [ERROR.UNAVAILABLE, ERROR.RATE_LIMITED]) {
  void test(`a transient ${code} during START is retried before the code is shown`, async (t) => {
    const { profile } = await fixture(t);
    const { buyerSignIn } = await import('@gyblos/buyer/profile-login');
    const script = scripted([new Error(code), pending, session]);
    const time = clock(vector.now);
    const accountId = await buyerSignIn(
      profile,
      vector.buyerNodeId,
      script.request,
      time.ui,
    );
    assert.equal(accountId, '42');
    assert.deepEqual(script.routes, [ROUTE.START, ROUTE.START, ROUTE.COMPLETE]);
    assert.deepEqual(time.waits, [5000, pending.interval * 1000]);
  });

  void test(`START gives up after a bounded number of transient ${code} refusals`, async (t) => {
    const { profile } = await fixture(t);
    const { buyerSignIn } = await import('@gyblos/buyer/profile-login');
    const script = scripted([
      new Error(code),
      new Error(code),
      new Error(code),
      pending,
    ]);
    const time = clock(vector.now);
    await assert.rejects(
      buyerSignIn(profile, vector.buyerNodeId, script.request, time.ui),
      { message: code },
    );
    assert.deepEqual(script.routes, [ROUTE.START, ROUTE.START, ROUTE.START]);
    assert.deepEqual(time.waits, [5000, 10000]);
    assert.equal(await profile.read(), undefined);
  });
}

void test('a terminal START refusal is not retried', async (t) => {
  const { profile } = await fixture(t);
  const { buyerSignIn } = await import('@gyblos/buyer/profile-login');
  const script = scripted([new Error(ERROR.INVALID), pending]);
  const time = clock(vector.now);
  await assert.rejects(
    buyerSignIn(profile, vector.buyerNodeId, script.request, time.ui),
    { message: ERROR.INVALID },
  );
  assert.deepEqual(script.routes, [ROUTE.START]);
  assert.deepEqual(time.waits, []);
});

void test('a transient COMPLETE failure never shortens a long advertised interval', async (t) => {
  const { profile } = await fixture(t);
  const { buyerSignIn } = await import('@gyblos/buyer/profile-login');
  const script = scripted([
    pending,
    { status: STATUS.PENDING, interval: 300 },
    new Error(ERROR.UNAVAILABLE),
    session,
  ]);
  const time = clock(vector.now);
  const accountId = await buyerSignIn(
    profile,
    vector.buyerNodeId,
    script.request,
    time.ui,
  );
  assert.equal(accountId, '42');
  assert.deepEqual(time.waits, [5000, 300000, 300000]);
});
