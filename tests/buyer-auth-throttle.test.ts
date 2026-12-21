import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BUYER_AUTH_ERRORS as ERROR,
  parseBuyerAuthError,
  BUYER_AUTH_ROUTES as PATH,
} from '@gyblos/protocol/buyer-auth';

import {
  assertUnavailable,
  fixture,
  nodeId,
  upstreamDetail,
} from './support/buyer-auth-diagnostics-fixture';

const THROTTLED = 'BUYER_AUTH_THROTTLED';
const restricted =
  'Access to this site has been restricted. Please wait a few minutes before you try again.';

async function assertPending(response: Response, interval: number) {
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'pending', interval });
}

void test('a GitHub 429 with Retry-After answers pending, keeps the challenge, and the device code still completes', async (t) => {
  const { state, post, begin, warnings } = fixture(t);
  const device = await begin();
  let polls = 0;
  state.poll = async () => {
    polls++;
    return new Response(upstreamDetail, {
      status: 429,
      headers: { 'retry-after': '300' },
    });
  };
  await assertPending(await post(PATH.COMPLETE, device.body), 300);
  const calls = warnings.mock.calls.map((call) => call.arguments);
  assert.deepEqual(calls, [[THROTTLED, 'github-poll', '429']]);
  assert.equal(JSON.stringify(calls).includes(upstreamDetail), false);
  state.now += 299_000;
  await assertPending(await post(PATH.COMPLETE, device.body), 1);
  assert.equal(polls, 1);
  state.now += 1_000;
  state.poll = async () =>
    Response.json({ access_token: 'synthetic-oauth-token' });
  const session = await post(PATH.COMPLETE, device.body);
  assert.equal(session.status, 200);
  assert.equal((await session.json()).status, 'authorized');
});

void test('a restricted GitHub 429 answers pending and logs the restricted cause only', async (t) => {
  const { state, post, begin, warnings } = fixture(t);
  const device = await begin();
  state.poll = async () =>
    Response.json(
      { code: 'synthetic-code', message: restricted },
      { status: 429, headers: { 'retry-after': '300' } },
    );
  await assertPending(await post(PATH.COMPLETE, device.body), 300);
  const calls = warnings.mock.calls.map((call) => call.arguments);
  assert.deepEqual(calls, [[THROTTLED, 'github-poll', 'restricted']]);
  assert.equal(JSON.stringify(calls).includes('Please wait'), false);
});

void test('a Retry-After that is not a count of seconds falls back to the default delay', async (t) => {
  const { state, post, begin } = fixture(t);
  const device = await begin();
  state.poll = async () =>
    new Response(upstreamDetail, {
      status: 429,
      headers: { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' },
    });
  await assertPending(await post(PATH.COMPLETE, device.body), 30);
});

void test('a GitHub 429 on the profile lookup is not throttled and spends the device code', async (t) => {
  const { state, post, begin, warnings } = fixture(t);
  const device = await begin();
  state.profile = async () =>
    new Response(upstreamDetail, {
      status: 429,
      headers: { 'retry-after': '300' },
    });
  await assertUnavailable(
    await post(PATH.COMPLETE, device.body),
    warnings,
    ['github-profile', '429'],
    [device.deviceToken, upstreamDetail, 'synthetic-oauth-token'],
  );
  const next = await post(PATH.COMPLETE, device.body);
  assert.equal(next.status, 401);
  assert.equal(parseBuyerAuthError(await next.json()), ERROR.UNAUTHORIZED);
});

void test('a GitHub 5xx or timeout during COMPLETE answers pending at the default delay', async (t) => {
  const { state, post, begin, warnings } = fixture(t);
  const device = await begin();
  state.poll = async () => new Response(upstreamDetail, { status: 503 });
  await assertPending(await post(PATH.COMPLETE, device.body), 30);
  assert.deepEqual(
    warnings.mock.calls.map((call) => call.arguments),
    [[THROTTLED, 'github-poll', '5xx']],
  );
  warnings.mock.resetCalls();
  state.now += 30_000;
  state.poll = async () => {
    throw new DOMException(upstreamDetail, 'TimeoutError');
  };
  await assertPending(await post(PATH.COMPLETE, device.body), 30);
  assert.deepEqual(
    warnings.mock.calls.map((call) => call.arguments),
    [[THROTTLED, 'github-poll', 'timeout']],
  );
});

void test('a throttled poll never asks GitHub again before the device code expires', async (t) => {
  const { state, post, begin } = fixture(t);
  const device = await begin();
  let polls = 0;
  state.poll = async () => {
    polls++;
    return new Response(upstreamDetail, {
      status: 429,
      headers: { 'retry-after': '300' },
    });
  };
  state.now += 839_600;
  await assertPending(await post(PATH.COMPLETE, device.body), 55);
  state.now += 55_200;
  await assertPending(await post(PATH.COMPLETE, device.body), 1);
  assert.equal(polls, 1);
});

void test('a GitHub network failure during COMPLETE answers pending', async (t) => {
  const { state, post, begin, warnings } = fixture(t);
  const device = await begin();
  state.poll = async () => {
    throw new TypeError(upstreamDetail);
  };
  await assertPending(await post(PATH.COMPLETE, device.body), 30);
  assert.deepEqual(
    warnings.mock.calls.map((call) => call.arguments),
    [[THROTTLED, 'github-poll', 'network']],
  );
});

void test('a Retry-After longer than the device code lifetime is clamped to what remains of it', async (t) => {
  const { state, post, begin } = fixture(t);
  const device = await begin();
  state.poll = async () =>
    new Response(upstreamDetail, {
      status: 429,
      headers: { 'retry-after': '5000' },
    });
  await assertPending(await post(PATH.COMPLETE, device.body), 895);
});

void test('the throttled delay never outlives the device code', async (t) => {
  const { state, post, begin } = fixture(t);
  const device = await begin();
  state.now += 840_000;
  state.poll = async () =>
    new Response(upstreamDetail, {
      status: 429,
      headers: { 'retry-after': '300' },
    });
  await assertPending(await post(PATH.COMPLETE, device.body), 55);
});

void test('a GitHub 403 during COMPLETE still answers unavailable', async (t) => {
  const { state, post, begin, warnings } = fixture(t);
  const device = await begin();
  state.poll = async () => new Response(upstreamDetail, { status: 403 });
  await assertUnavailable(
    await post(PATH.COMPLETE, device.body),
    warnings,
    ['github-poll', '4xx'],
    [device.deviceToken, upstreamDetail],
  );
});

void test('a GitHub 429 on START answers rate limited and logs the start phase', async (t) => {
  const { state, post, warnings } = fixture(t);
  state.start = async () => new Response(upstreamDetail, { status: 429 });
  const response = await post(PATH.START, { buyerNodeId: nodeId });
  assert.equal(response.status, 429);
  assert.equal(parseBuyerAuthError(await response.json()), ERROR.RATE_LIMITED);
  const calls = warnings.mock.calls.map((call) => call.arguments);
  assert.deepEqual(calls, [[THROTTLED, 'github-start', '429']]);
  assert.equal(JSON.stringify(calls).includes(upstreamDetail), false);
});

void test('a restricted GitHub 429 on START answers rate limited with the restricted cause', async (t) => {
  const { state, post, warnings } = fixture(t);
  state.start = async () =>
    Response.json(
      { code: 'synthetic-code', message: restricted },
      { status: 429 },
    );
  const response = await post(PATH.START, { buyerNodeId: nodeId });
  assert.equal(response.status, 429);
  assert.equal(parseBuyerAuthError(await response.json()), ERROR.RATE_LIMITED);
  assert.deepEqual(
    warnings.mock.calls.map((call) => call.arguments),
    [[THROTTLED, 'github-start', 'restricted']],
  );
});
