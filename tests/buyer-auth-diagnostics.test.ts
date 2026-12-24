import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import {
  BUYER_AUTH_ERRORS as ERROR,
  parseBuyerAuthError,
  BUYER_AUTH_ROUTES as PATH,
} from '@gyblos/protocol/buyer-auth';

import {
  assertUnavailable,
  fixture,
  LEASE_MS,
  nodeId,
  upstreamDetail,
} from './support/buyer-auth-diagnostics-fixture';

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

function withFailingCleanup(
  bindings: ReturnType<typeof fixture>['bindings'],
  database: ReturnType<typeof fixture>['database'],
) {
  return {
    ...bindings,
    AUTH_DB: {
      prepare(query: string) {
        if (/^\s*delete\s+from\s+"buyer_challenges"/i.test(query))
          throw new Error(upstreamDetail);
        return database.prepare(query);
      },
      batch: (statements: Parameters<typeof database.batch>[0]) =>
        database.batch(statements),
    },
  };
}

void test('a failed cleanup after a denied poll keeps the denial', async (t) => {
  const { state, post, begin, bindings, database } = fixture(t);
  const device = await begin();
  state.poll = async () => Response.json({ error: 'access_denied' });
  const response = await post(
    PATH.COMPLETE,
    device.body,
    withFailingCleanup(bindings, database),
  );
  assert.equal(response.status, 403);
  assert.equal(parseBuyerAuthError(await response.json()), ERROR.DENIED);
});

void test('a failed cleanup after a denied poll logs a content-free cleanup diagnostic', async (t) => {
  const { state, post, begin, bindings, database, warnings } = fixture(t);
  const device = await begin();
  state.poll = async () => Response.json({ error: 'access_denied' });
  await post(
    PATH.COMPLETE,
    device.body,
    withFailingCleanup(bindings, database),
  );
  const calls = warnings.mock.calls.map((call) => call.arguments);
  assert.deepEqual(calls, [['BUYER_AUTH_CLEANUP', 'd1', 'error']]);
  assert.equal(JSON.stringify(calls).includes(upstreamDetail), false);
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
