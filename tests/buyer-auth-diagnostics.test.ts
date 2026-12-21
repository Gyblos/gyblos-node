import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test, { type TestContext } from 'node:test';

import { createAuthWorker } from '@gyblos/buyer-auth/worker';
import {
  buyerProofBytes,
  BUYER_AUTH_ERRORS as ERROR,
  BUYER_AUTH_LIMITS as LIMIT,
  parseBuyerAuthError,
  parseBuyerDeviceStart,
  BUYER_AUTH_ROUTES as PATH,
} from '@gyblos/protocol/buyer-auth';

import { createSqliteCreditsD1 } from './support/free-credits-d1';

const DIAGNOSTIC = 'BUYER_AUTH_UNAVAILABLE';
const pair = generateKeyPairSync('ed25519');
const nodeId = Buffer.from(
  pair.publicKey.export({ format: 'jwk' }).x!,
  'base64url',
).toString('hex');
const clock = 1_800_000_000_000;
const upstreamDetail = 'synthetic-provider-detail';
const LEASE_MS = 30_000;

function fixture(t: TestContext) {
  const database = createSqliteCreditsD1(
    new URL('../apps/buyer-auth/migrations/', import.meta.url),
  );
  t.after(() => database.raw.close());
  const keys = generateKeyPairSync('ed25519');
  const warnings = t.mock.method(console, 'warn', () => undefined);
  const state = {
    now: clock,
    start: async (): Promise<Response> =>
      Response.json({
        device_code: 'synthetic-device-code',
        user_code: 'BCDF-1234',
        verification_uri: LIMIT.verificationUri,
        expires_in: 900,
        interval: 5,
      }),
    poll: async (): Promise<Response> =>
      Response.json({ access_token: 'synthetic-oauth-token' }),
    profile: async (): Promise<Response> => Response.json({ id: 42 }),
  };
  const bindings: Record<string, unknown> = {
    AUTH_DB: database,
    AUTH_NODE_LIMITER: { limit: async () => ({ success: true }) },
    AUTH_ACCOUNT_LIMITER: { limit: async () => ({ success: true }) },
    AUTH_IP_LIMITER: { limit: async () => ({ success: true }) },
    AUTH_GITHUB_CLIENT_ID: 'test',
    AUTH_KEY_ID: 'test',
    AUTH_SIGNING_KEY: keys.privateKey
      .export({ type: 'pkcs8', format: 'der' })
      .toString('base64'),
  };
  const worker = createAuthWorker(
    () => state.now,
    async (url, init) => {
      assert.equal(init.redirect, 'manual');
      if (url === 'https://github.com/login/device/code') return state.start();
      if (url === 'https://github.com/login/oauth/access_token')
        return state.poll();
      assert.equal(url, 'https://api.github.com/user');
      return state.profile();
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
    const device = parseBuyerDeviceStart(await response.json());
    state.now += device.interval * 1000;
    return {
      deviceToken: device.deviceToken,
      userCode: device.userCode,
      body: {
        deviceToken: device.deviceToken,
        nodeProof: sign(
          null,
          buyerProofBytes(PATH.COMPLETE, nodeId, device.deviceToken),
          pair.privateKey,
        ).toString('hex'),
      },
    };
  }
  return { state, post, begin, bindings, warnings };
}

type Warnings = ReturnType<typeof fixture>['warnings'];

async function assertUnavailable(
  response: Response,
  warnings: Warnings,
  expected: readonly string[],
  canaries: readonly string[],
) {
  assert.equal(response.status, 503);
  assert.equal(parseBuyerAuthError(await response.json()), ERROR.UNAVAILABLE);
  const calls = warnings.mock.calls.map((call) => call.arguments);
  assert.deepEqual(calls, [[DIAGNOSTIC, ...expected]]);
  const logged = JSON.stringify(calls);
  for (const canary of canaries) assert.equal(logged.includes(canary), false);
}

void test('a GitHub start failure logs its phase and status class only', async (t) => {
  const { state, post, warnings } = fixture(t);
  state.start = async () => new Response(upstreamDetail, { status: 503 });
  const response = await post(PATH.START, { buyerNodeId: nodeId });
  await assertUnavailable(
    response,
    warnings,
    ['github-start', '5xx'],
    [upstreamDetail, nodeId],
  );
});

void test('a GitHub poll rate limit logs the poll phase and status class', async (t) => {
  const { state, post, begin, warnings } = fixture(t);
  const device = await begin();
  state.poll = async () => new Response(upstreamDetail, { status: 429 });
  const response = await post(PATH.COMPLETE, device.body);
  await assertUnavailable(
    response,
    warnings,
    ['github-poll', '4xx'],
    [device.deviceToken, device.userCode, upstreamDetail],
  );
});

void test('a GitHub poll network failure and timeout log distinct causes', async (t) => {
  const { state, post, begin, warnings } = fixture(t);
  const device = await begin();
  state.poll = async () => {
    throw new TypeError(upstreamDetail);
  };
  await assertUnavailable(
    await post(PATH.COMPLETE, device.body),
    warnings,
    ['github-poll', 'network'],
    [upstreamDetail],
  );
  warnings.mock.resetCalls();
  state.now += LEASE_MS;
  state.poll = async () => {
    throw new DOMException(upstreamDetail, 'TimeoutError');
  };
  await assertUnavailable(
    await post(PATH.COMPLETE, device.body),
    warnings,
    ['github-poll', 'timeout'],
    [upstreamDetail],
  );
});

void test('a GitHub device error logs only an allowlisted code', async (t) => {
  const { state, post, begin, warnings } = fixture(t);
  const device = await begin();
  state.poll = async () => Response.json({ error: 'device_flow_disabled' });
  await assertUnavailable(
    await post(PATH.COMPLETE, device.body),
    warnings,
    ['github-poll', 'device_flow_disabled'],
    [device.deviceToken],
  );
  warnings.mock.resetCalls();
  state.now += LEASE_MS;
  state.poll = async () => Response.json({ error: upstreamDetail });
  await assertUnavailable(
    await post(PATH.COMPLETE, device.body),
    warnings,
    ['github-poll', 'other'],
    [upstreamDetail],
  );
});

async function consumedDeviceCode(t: TestContext, error: string) {
  const { state, post, begin, warnings } = fixture(t);
  const device = await begin();
  state.poll = async () => Response.json({ error });
  const response = await post(PATH.COMPLETE, device.body);
  assert.equal(response.status, 410);
  assert.equal(parseBuyerAuthError(await response.json()), ERROR.EXPIRED);
  assert.equal(warnings.mock.callCount(), 0);
  const next = await post(PATH.COMPLETE, device.body);
  assert.equal(next.status, 401);
  assert.equal(parseBuyerAuthError(await next.json()), ERROR.UNAUTHORIZED);
}

void test('a consumed device code ends the sign-in as expired and spends the challenge', (t) =>
  consumedDeviceCode(t, 'incorrect_device_code'));

void test('a bad verification code ends the sign-in as expired and spends the challenge', (t) =>
  consumedDeviceCode(t, 'bad_verification_code'));

void test('a GitHub profile failure logs the profile phase and spends the device code', async (t) => {
  const { state, post, begin, warnings } = fixture(t);
  const device = await begin();
  const profile = state.profile;
  state.profile = async () => new Response(upstreamDetail, { status: 500 });
  await assertUnavailable(
    await post(PATH.COMPLETE, device.body),
    warnings,
    ['github-profile', '5xx'],
    [device.deviceToken, upstreamDetail, 'synthetic-oauth-token'],
  );
});

void test('a failed profile lookup spends the device code so the next poll is unauthorized', async (t) => {
  const { state, post, begin } = fixture(t);
  const device = await begin();
  const profile = state.profile;
  state.profile = async () => new Response(upstreamDetail, { status: 500 });
  assert.equal((await post(PATH.COMPLETE, device.body)).status, 503);
  state.profile = profile;
  const next = await post(PATH.COMPLETE, device.body);
  assert.equal(next.status, 401);
  assert.equal(parseBuyerAuthError(await next.json()), ERROR.UNAUTHORIZED);
});

void test('a profile body that fails mid-stream logs the profile phase and spends the device code', async (t) => {
  const { state, post, begin, warnings } = fixture(t);
  const device = await begin();
  state.profile = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"id":'));
          controller.error(new TypeError(upstreamDetail));
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  await assertUnavailable(
    await post(PATH.COMPLETE, device.body),
    warnings,
    ['github-profile', 'network'],
    [device.deviceToken, upstreamDetail, 'synthetic-oauth-token'],
  );
  const next = await post(PATH.COMPLETE, device.body);
  assert.equal(next.status, 401);
  assert.equal(parseBuyerAuthError(await next.json()), ERROR.UNAUTHORIZED);
});

void test('a D1 failure logs the D1 phase without the database error text', async (t) => {
  const { post, warnings, bindings } = fixture(t);
  const failing = {
    ...bindings,
    AUTH_DB: {
      prepare() {
        throw new Error(upstreamDetail);
      },
      batch() {
        throw new Error(upstreamDetail);
      },
    },
  };
  await assertUnavailable(
    await post(PATH.START, { buyerNodeId: nodeId }, failing),
    warnings,
    ['d1', 'error'],
    [upstreamDetail, nodeId],
  );
});

void test('an invalid signing key logs the signing phase before any GitHub request', async (t) => {
  const { post, warnings, bindings, state } = fixture(t);
  let calls = 0;
  state.start = async () => {
    calls++;
    return Response.json({});
  };
  await assertUnavailable(
    await post(
      PATH.START,
      { buyerNodeId: nodeId },
      {
        ...bindings,
        AUTH_SIGNING_KEY: 'not-a-pkcs8-key',
      },
    ),
    warnings,
    ['signing', 'error'],
    [],
  );
  assert.equal(calls, 0);
});

void test('an invalid issuer key identifier logs the configuration phase', async (t) => {
  const { post, warnings, bindings } = fixture(t);
  await assertUnavailable(
    await post(
      PATH.START,
      { buyerNodeId: nodeId },
      {
        ...bindings,
        AUTH_KEY_ID: 'invalid key!',
      },
    ),
    warnings,
    ['config', 'invalid'],
    [],
  );
});
