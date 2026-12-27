import assert from 'node:assert/strict';
import test from 'node:test';

import { SecretKey } from '@number0/iroh';

import { verifierAccess } from '@gyblos/model-verifier/access';
import { MODEL_VERIFIER_CODES } from '@gyblos/model-verifier/constants';
import {
  BUYER_AUTH_LIMITS as LIMIT,
  BUYER_AUTH_ROUTES as R,
  verifyBuyerAccess,
} from '@gyblos/protocol/buyer-auth';

import { fixture, sessionCount } from './support/buyer-auth-worker';

void test('verifier polls, rotates and revokes its temporary node session through the issuer', async (t) => {
  const { post, key, state, database } = fixture(t);
  const secret = SecretKey.generate();
  const node = secret.public().toString();
  const requests: [string, number][] = [];
  state.error = 'authorization_pending';
  const access = verifierAccess(
    { id: () => secret.public(), secretKey: () => secret },
    {
      keys: [key],
      now: () => state.now,
      wait: async (ms) => {
        state.now += ms;
      },
      display: () => {},
      async request(route, body) {
        const response = await post(route, body);
        requests.push([route, response.status]);
        if (!response.ok) t.diagnostic(route + ' ' + response.status);
        if (route === R.COMPLETE) state.error = '';
        return response.json();
      },
    },
  );
  const first = await access.token();
  assert.ok(await verifyBuyerAccess(first, node, [key], state.now));
  assert.equal(sessionCount(database), 1);
  state.now += LIMIT.accessMs;
  const renewed = await access.token();
  assert.ok(renewed !== first);
  assert.ok(await verifyBuyerAccess(renewed, node, [key], state.now));
  await access.close();
  assert.equal(sessionCount(database), 0);
  assert.deepEqual(requests, [
    [R.START, 200],
    [R.COMPLETE, 200],
    [R.COMPLETE, 200],
    [R.REFRESH, 200],
    [R.LOGOUT, 200],
  ]);
});

for (const route of [R.COMPLETE, R.REFRESH]) {
  void test(`verifier fails closed on a different node key at ${route}`, async (t) => {
    const { post, key, state, database } = fixture(t);
    const secret = SecretKey.generate();
    const other = SecretKey.generate();
    let current = route === R.COMPLETE ? other : secret;
    const statuses: number[] = [];
    t.mock.method(console, 'error', () => {});
    const access = verifierAccess(
      { id: () => secret.public(), secretKey: () => current },
      {
        keys: [key],
        now: () => state.now,
        wait: async (ms) => {
          state.now += ms;
        },
        display: () => {},
        async request(path, body) {
          const response = await post(path, body);
          if (path === route) statuses.push(response.status);
          return response.json();
        },
      },
    );
    if (route === R.REFRESH) {
      await access.token();
      state.now += LIMIT.accessMs;
      current = other;
    }
    await assert.rejects(access.token(), {
      code: MODEL_VERIFIER_CODES.AUTH_REQUIRED,
    });
    await assert.rejects(access.token(), {
      code: MODEL_VERIFIER_CODES.AUTH_REQUIRED,
    });
    assert.deepEqual(statuses, [401]);
    await access.close();
    assert.equal(sessionCount(database), 0);
  });
}
