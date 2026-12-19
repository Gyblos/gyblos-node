import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test, { type TestContext } from 'node:test';

import { createAuthWorker } from '@gyblos/buyer-auth/worker';
import {
  BUYER_AUTH_ERRORS as ERROR,
  BUYER_AUTH_LIMITS as LIMIT,
  parseBuyerAuthError,
  parseBuyerDeviceStart,
  parseBuyerLogout,
  parseBuyerSession,
  parseBuyerSessionResult,
  BUYER_AUTH_ROUTES as PATH,
  verifyBuyerAccess,
} from '@gyblos/protocol/buyer-auth';

import { createSqliteCreditsD1 } from './support/free-credits-d1';

const nodeId = 'de'.repeat(32);
const clock = 1_800_000_000_000;
const fixture = (t: TestContext) => {
  const database = createSqliteCreditsD1(
    new URL('../apps/buyer-auth/migrations/', import.meta.url),
  );
  t.after(() => database.raw.close());
  const state = {
    now: clock,
    id: 42,
    calls: 0,
    error: '',
    rate: true,
    tokenStatus: 200,
    onProfile: async (): Promise<void> => undefined,
  };
  const keys = generateKeyPairSync('ed25519');
  const key = {
    kid: 'test',
    publicKey: Buffer.from(
      keys.publicKey.export({ format: 'jwk' }).x!,
      'base64url',
    ).toString('hex'),
  };
  const bindings = {
    AUTH_DB: database,
    AUTH_IP_LIMITER: { limit: async () => ({ success: state.rate }) },
    AUTH_GITHUB_CLIENT_ID: 'test',
    AUTH_KEY_ID: key.kid,
    AUTH_SIGNING_KEY: keys.privateKey
      .export({ type: 'pkcs8', format: 'der' })
      .toString('base64'),
  };
  const worker = createAuthWorker(
    () => state.now,
    async (url, init) => {
      state.calls++;
      assert.equal(init.redirect, 'manual');
      if (url === 'https://github.com/login/device/code') {
        assert.equal(String(init.body), 'client_id=test');
        return Response.json({
          device_code: 'synthetic-device-code',
          user_code: 'BCDF-1234',
          verification_uri: LIMIT.verificationUri,
          expires_in: 900,
          interval: 5,
        });
      }
      if (url === 'https://github.com/login/oauth/access_token') {
        if (state.error) return Response.json({ error: state.error });
        return Response.json(
          { access_token: 'synthetic-oauth-token' },
          { status: state.tokenStatus },
        );
      }
      assert.equal(url, 'https://api.github.com/user');
      assert.equal(
        new Headers(init.headers).get('authorization'),
        'Bearer synthetic-oauth-token',
      );
      await state.onProfile();
      return Response.json({
        id: state.id,
        login: 'synthetic-account',
        created_at: new Date(state.now).toISOString(),
      });
    },
  );
  const post = (path: string, body: unknown, env: unknown = bindings) =>
    worker.fetch(
      new Request('https://auth.example' + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      env,
    );
  async function begin() {
    const response = await post(PATH.START, { buyerNodeId: nodeId });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const device = parseBuyerDeviceStart(await response.json());
    state.now += device.interval * 1000;
    return { deviceToken: device.deviceToken };
  }
  async function login() {
    const response = await post(PATH.COMPLETE, await begin());
    assert.equal(response.status, 200);
    return parseBuyerSession(await response.json());
  }
  return { state, key, database, post, login, begin, worker, bindings };
};
void test('an account created today may sign in once with one device code and receive a node-only credential', async (t) => {
  const { begin, post, state, key, database } = fixture(t);
  const device = await begin();
  state.error = 'authorization_pending';
  assert.deepEqual(
    parseBuyerSessionResult(await (await post(PATH.COMPLETE, device)).json()),
    { status: 'pending', interval: 5 },
  );
  await post(PATH.COMPLETE, device);
  assert.equal(state.calls, 2);
  state.now += 5000;
  state.error = 'slow_down';
  assert.deepEqual(await (await post(PATH.COMPLETE, device)).json(), {
    status: 'pending',
    interval: 10,
  });
  state.now += 10000;
  state.error = '';
  const session = parseBuyerSession(
    await (await post(PATH.COMPLETE, device)).json(),
  );
  assert.equal(session.accountId, '42');
  assert.equal(session.refreshExpiresAt, state.now + LIMIT.refreshMs);
  assert.equal(session.expiresAt, state.now + LIMIT.accessMs);
  assert.equal(
    await verifyBuyerAccess(session.accessToken, nodeId, [key], state.now),
    true,
  );
  assert.equal((await post(PATH.COMPLETE, device)).status, 401);
  const stored = JSON.stringify(
    database.raw.prepare('select * from buyer_sessions').all(),
  );
  for (const secret of [
    device.deviceToken,
    session.refreshToken,
    session.accessToken,
    'synthetic-oauth-token',
    'synthetic-account',
  ])
    assert.equal(stored.includes(secret), false);
});

void test('two concurrent renewals have one winner and neither contacts GitHub', async (t) => {
  const { login, state, post } = fixture(t);
  const { refreshToken } = await login();
  const calls = state.calls;
  state.now += LIMIT.accessMs;
  const responses = await Promise.all([
    post(PATH.REFRESH, { refreshToken }),
    post(PATH.REFRESH, { refreshToken }),
  ]);
  assert.deepEqual(
    responses.map((response) => response.status).sort(),
    [200, 401],
  );
  const session = parseBuyerSession(
    await responses.find((response) => response.ok)!.json(),
  );
  assert.notEqual(session.refreshToken, refreshToken);
  assert.equal(state.calls, calls);
  state.now = session.refreshExpiresAt;
  assert.equal(
    (await post(PATH.REFRESH, { refreshToken: session.refreshToken })).status,
    401,
  );
});

void test('local logout only revokes one device and global logout affects the account even during rotation', async (t) => {
  const { post, login, state } = fixture(t);
  const first = await login();
  const second = await login();
  assert.deepEqual(
    parseBuyerLogout(
      await (
        await post(PATH.LOGOUT, {
          refreshToken: first.refreshToken,
          all: false,
        })
      ).json(),
    ),
    { revoked: true },
  );
  assert.equal(
    (await post(PATH.REFRESH, { refreshToken: first.refreshToken })).status,
    401,
  );
  const third = await login();
  state.id++;
  const other = await login();
  const [revoked, renewed] = await Promise.all([
    post(PATH.LOGOUT, { refreshToken: second.refreshToken, all: true }),
    post(PATH.REFRESH, { refreshToken: third.refreshToken }),
  ]);
  assert.equal(revoked.status, 200);
  const refreshToken = renewed.ok
    ? parseBuyerSession(await renewed.json()).refreshToken
    : third.refreshToken;
  for (const token of [refreshToken, second.refreshToken])
    assert.equal(
      (await post(PATH.REFRESH, { refreshToken: token })).status,
      401,
    );
  assert.equal(
    (await post(PATH.REFRESH, { refreshToken: other.refreshToken })).status,
    200,
  );
});

void test('device denial and expiry cannot be retried, malformed input and absent bindings fail closed', async (t) => {
  const { post, state, begin } = fixture(t);
  const device = await begin();
  state.error = 'access_denied';
  assert.equal(
    parseBuyerAuthError(await (await post(PATH.COMPLETE, device)).json()),
    ERROR.DENIED,
  );
  assert.equal((await post(PATH.COMPLETE, device)).status, 401);
  const expired = await begin();
  state.now += 900000;
  assert.equal(
    parseBuyerAuthError(await (await post(PATH.COMPLETE, expired)).json()),
    ERROR.EXPIRED,
  );
  const calls = state.calls;
  assert.equal(
    (await post(PATH.START, { buyerNodeId: nodeId, extra: true })).status,
    400,
  );
  assert.equal(
    (await post(PATH.START, { buyerNodeId: nodeId }, {})).status,
    503,
  );
  assert.equal(
    (await post(PATH.START, { buyerNodeId: 'x'.repeat(4096) })).status,
    413,
  );
  state.rate = false;
  assert.equal((await post(PATH.START, { buyerNodeId: nodeId })).status, 429);
  assert.equal(state.calls, calls);
});

void test('retention deletes expired devices and sessions without retaining raw credentials', async (t) => {
  const { begin, login, database, state, worker, bindings } = fixture(t);
  const session = await login();
  const device = await begin();
  const rows = (table: string) =>
    database.raw.prepare('select * from ' + table).all();
  const stored = JSON.stringify(rows('buyer_challenges'));
  assert.equal(stored.includes('synthetic-device-code'), false);
  assert.equal(stored.includes(device.deviceToken), false);
  state.now += LIMIT.maxDeviceSeconds * LIMIT.msPerSecond;
  await worker.scheduled({}, bindings);
  assert.equal(rows('buyer_challenges').length, 0);
  assert.equal(rows('buyer_sessions').length, 1);
  state.now = session.refreshExpiresAt;
  await worker.scheduled({}, bindings);
  assert.equal(rows('buyer_sessions').length, 0);
});
void test('issuer configuration is validated before requesting a device code', async (t) => {
  const { bindings, post, state } = fixture(t);
  const result = await post(
    PATH.START,
    { buyerNodeId: nodeId },
    { ...bindings, AUTH_KEY_ID: 'invalid key!' },
  );
  assert.equal(result.status, 503);
  assert.equal(parseBuyerAuthError(await result.json()), ERROR.UNAVAILABLE);
  assert.equal(state.calls, 0);
});
void test('private GitHub errors are static and do not contain tokens or account details', async (t) => {
  const { state, begin, post } = fixture(t);
  const device = await begin();
  state.error = 'synthetic-provider-detail';
  const result = await post(PATH.COMPLETE, device);
  assert.equal(result.status, 503);
  assert.equal(parseBuyerAuthError(await result.json()), ERROR.UNAVAILABLE);
  assert.equal(result.headers.get('cache-control'), 'no-store');
});

void test('an HTTP error carrying an OAuth token never authorizes a session', async (t) => {
  const { post, state, begin, database } = fixture(t);
  const device = await begin();
  state.tokenStatus = 400;
  const response = await post(PATH.COMPLETE, device);
  assert.equal(response.status, 503);
  assert.equal(parseBuyerAuthError(await response.json()), ERROR.UNAVAILABLE);
  assert.equal(state.calls, 2);
  assert.equal(
    database.raw.prepare('select * from buyer_sessions').all().length,
    0,
  );
});

void test('a slow profile request retains the poll lease across both GitHub exchanges', async (t) => {
  const { post, state, begin } = fixture(t);
  const device = await begin();
  let duplicate: unknown;
  state.onProfile = async () => {
    state.onProfile = async () => undefined;
    state.now += 11000;
    duplicate = await (await post(PATH.COMPLETE, device)).json();
  };
  const response = await post(PATH.COMPLETE, device);
  assert.equal(response.status, 200);
  assert.equal(parseBuyerSession(await response.json()).accountId, '42');
  assert.ok(
    duplicate && typeof duplicate === 'object' && 'interval' in duplicate,
  );
  assert.equal(state.calls, 3);
});
