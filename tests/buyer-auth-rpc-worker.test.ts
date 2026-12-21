import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';

import {
  BUYER_AUTH_ERRORS as ERROR,
  BUYER_AUTH_LIMITS as LIMIT,
  BUYER_AUTH_ROUTES as PATH,
  verifyBuyerAccess,
  verifyBuyerRpcAccess,
  type BuyerProofRoute,
} from '@gyblos/protocol/buyer-auth';

import {
  fixture,
  nodeId,
  proof,
  rotation,
  sessionCount,
} from './support/buyer-auth-fixture';

function rpcRequest(refreshToken: string, route: BuyerProofRoute = PATH.RPC) {
  return { refreshToken, nodeProof: proof(route, refreshToken) };
}
async function rpcAccess(response: Response) {
  const body: unknown = await response.json();
  assert.ok(typeof body === 'object' && body !== null);
  assert.deepEqual(Object.keys(body).sort(), ['expiresAt', 'rpcToken']);
  return body as { rpcToken: string; expiresAt: number };
}

void test('a signed-in node gets an RPC token for its account without rotating its session or calling GitHub', async (t) => {
  const { login, post, state, key, database } = fixture(t);
  const session = await login();
  const calls = state.calls;
  const response = await post(PATH.RPC, rpcRequest(session.refreshToken));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const { rpcToken, expiresAt } = await rpcAccess(response);
  assert.deepEqual(await verifyBuyerRpcAccess(rpcToken, [key], state.now), {
    buyerNodeId: nodeId,
    accountId: '42',
    expiresAt,
  });
  assert.equal(expiresAt, state.now + 300_000);
  assert.equal(
    await verifyBuyerAccess(rpcToken, nodeId, [key], state.now),
    false,
  );
  assert.equal(state.calls, calls);
  assert.equal(sessionCount(database), 1);
  assert.equal(
    (await post(PATH.REFRESH, rotation(session.refreshToken))).status,
    200,
  );
});

void test('an RPC token needs a live refresh token and a proof for the RPC route from the stored node', async (t) => {
  const { login, post, state } = fixture(t);
  const { refreshToken } = await login();
  const other = generateKeyPairSync('ed25519').privateKey;
  for (const body of [
    rpcRequest(refreshToken, PATH.REFRESH),
    rpcRequest(refreshToken, PATH.COMPLETE),
    { refreshToken, nodeProof: proof(PATH.RPC, refreshToken, other) },
    rpcRequest('34'.repeat(32)),
  ])
    assert.equal((await post(PATH.RPC, body)).status, 401);
  assert.equal(
    (await post(PATH.REFRESH, rpcRequest(refreshToken))).status,
    401,
  );
  assert.equal((await post(PATH.RPC, { refreshToken })).status, 400);
  assert.equal(
    (await post(PATH.RPC, { ...rpcRequest(refreshToken), extra: 1 })).status,
    400,
  );
  assert.equal((await post(PATH.RPC, rpcRequest(refreshToken))).status, 200);
  state.now += LIMIT.refreshMs;
  assert.equal((await post(PATH.RPC, rpcRequest(refreshToken))).status, 401);
});

void test('a logged out session gets no RPC token, and node and account limits refuse one', async (t) => {
  const { login, post, bindings } = fixture(t);
  const { refreshToken } = await login();
  for (const scope of ['AUTH_NODE_LIMITER', 'AUTH_ACCOUNT_LIMITER']) {
    const response = await post(PATH.RPC, rpcRequest(refreshToken), {
      ...bindings,
      [scope]: { limit: async () => ({ success: false }) },
    });
    assert.equal(response.status, 429);
    assert.deepEqual(await response.json(), { error: ERROR.RATE_LIMITED });
  }
  assert.equal(
    (await post(PATH.LOGOUT, { refreshToken, all: false })).status,
    200,
  );
  assert.equal((await post(PATH.RPC, rpcRequest(refreshToken))).status, 401);
});
