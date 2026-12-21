import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { sessionRequest } from '@gyblos/buyer/profile-login';
import { routedRpc, rpcTokenSource } from '@gyblos/buyer/rpc-route';
import { BUYER_RPC_ROUTE_DIAGNOSTICS } from '@gyblos/buyer/rpc-route-constants';
import { DEVNET_USDC, MAINNET_RPC_URL } from '@gyblos/config';
import { BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import { RPC_PROXY_URL } from '@gyblos/config/rpc-proxy';
import { nodeKeySigner, setupRole } from '@gyblos/node/roles';
import {
  buyerProofBytes,
  issueBuyerRpcAccess,
  BUYER_AUTH_ROUTES as ROUTES,
} from '@gyblos/protocol/buyer-auth';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { bytesHex } from '@gyblos/protocol/public-validation';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import {
  body,
  clock,
  key,
  nodeId,
  refreshToken,
  settle,
  signer,
  tokens,
  until,
} from './support/rpc-route';

const post = { method: 'POST', body, headers: { 'content-type': 'json' } };

void test('the RPC token comes from the issuer RPC route with the current refresh token, never delays a call, and is renewed in the background a minute before expiry', async () => {
  const { state, source } = tokens();
  assert.equal(source.token(), undefined);
  await until(() => source.token());
  const first = source.token();
  assert.ok(first);
  assert.deepEqual(state.calls, [[ROUTES.RPC, { refreshToken }]]);
  state.now += 239_000;
  assert.equal(source.token(), first);
  assert.equal(state.calls.length, 1);
  state.now += 2_000;
  assert.equal(source.token(), first);
  await until(() => source.token() !== first);
  assert.equal(state.calls.length, 2);
  const second = source.token();
  assert.ok(second && second !== first);
});

void test('a token for another node, a failed issue or no session gives no token, reports the failure and backs off', async () => {
  const other = tokens({ node: 'ef'.repeat(32) });
  other.source.token();
  await until(() => other.state.reports === 1);
  assert.equal(other.source.token(), undefined);
  const failing = tokens({ fail: true });
  failing.source.token();
  await until(() => failing.state.reports === 1);
  assert.equal(failing.source.token(), undefined);
  await settle();
  assert.equal(failing.state.calls.length, 1);
  assert.equal(failing.state.reports, 1);
  failing.state.now += 10_001;
  failing.source.token();
  await until(() => failing.state.calls.length === 2);
  const none = rpcTokenSource({
    session: async () => undefined,
    request: async () => assert.fail('no session, no request'),
    nodeId,
    keys: [key],
    now: () => clock,
  });
  none.token();
  await settle();
  assert.equal(none.token(), undefined);
});

void test('a dropped token is not asked for again until the back-off ends, so repeated 401s cost one issuer request per window', async () => {
  const { state, source } = tokens();
  await until(() => source.token());
  const first = source.token();
  assert.ok(first);
  for (let attempt = 0; attempt < 5; attempt++) {
    source.drop(first);
    assert.equal(source.token(), undefined);
    await settle();
  }
  assert.equal(state.calls.length, 1);
  state.now += 10_001;
  source.token();
  await until(() => source.token());
  assert.equal(state.calls.length, 2);
});

void test('the issuer request for an RPC token carries a node proof signed for the RPC route', async (t) => {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'gyblos-rpc-route-')),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  t.mock.property(process, 'env', {
    ...process.env,
    GYBLOS_HOME: join(directory, 'home'),
  });
  const role = await setupRole({ role: P2P_ROLES.BUYER, mint: DEVNET_USDC });
  const sent: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    sent.push([url.href, JSON.parse(String(init.body))]);
    return Response.json({ rpcToken: 'x', expiresAt: 1 });
  });
  await sessionRequest(BUYER_AUTH_ORIGIN, role.nodeId)(ROUTES.RPC, {
    refreshToken,
  });
  const signer = await nodeKeySigner(P2P_ROLES.BUYER);
  assert.deepEqual(sent, [
    [
      new URL(ROUTES.RPC, BUYER_AUTH_ORIGIN).href,
      {
        refreshToken,
        nodeProof: bytesHex(
          await signer(buyerProofBytes(ROUTES.RPC, role.nodeId, refreshToken)),
        ),
      },
    ],
  ]);
});

async function signedIn(
  t: TestContext,
  issuer: (nodeId: string) => Promise<Response>,
) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'gyblos-rpc-route-')),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  t.mock.property(process, 'env', {
    ...process.env,
    GYBLOS_HOME: join(directory, 'home'),
  });
  const role = await setupRole({ role: P2P_ROLES.BUYER, mint: DEVNET_USDC });
  const sent: [string, string | null][] = [];
  t.mock.method(
    globalThis,
    'fetch',
    async (url: URL | string, init?: RequestInit) => {
      const href = String(url);
      sent.push([href, new Headers(init?.headers).get('authorization')]);
      if (href === new URL(ROUTES.RPC, BUYER_AUTH_ORIGIN).href)
        return issuer(role.nodeId);
      return new Response('{"jsonrpc":"2.0","id":1,"result":7}');
    },
  );
  const records: DiagnosticRecord[] = [];
  const fetcher = routedRpc(
    role,
    (record) => records.push(record),
    {
      read: async () => ({
        session: { refreshToken, refreshExpiresAt: Date.now() + 60_000 },
      }),
    },
    [key],
  );
  return { sent, records, fetcher };
}

void test('a signed-in buyer startup reads mainnet through the public RPC until the issuer gives its node a token, then through the proxy', async (t) => {
  const { sent, records, fetcher } = await signedIn(t, async (node) =>
    Response.json(
      await issueBuyerRpcAccess(key.kid, node, '42', Date.now(), signer),
    ),
  );
  assert.equal((await (await fetcher(MAINNET_RPC_URL, post)).json()).result, 7);
  assert.deepEqual(sent[0], [MAINNET_RPC_URL, null]);
  await until(async () => {
    assert.equal(
      (await (await fetcher(MAINNET_RPC_URL, post)).json()).result,
      7,
    );
    return sent.at(-1)?.[0] === RPC_PROXY_URL;
  });
  assert.deepEqual(
    sent.map(([url]) => url).filter((url) => url !== MAINNET_RPC_URL),
    [new URL(ROUTES.RPC, BUYER_AUTH_ORIGIN).href, RPC_PROXY_URL],
  );
  assert.match(sent.at(-1)![1] ?? '', /^Bearer ey/u);
  assert.deepEqual(records, []);
});

void test('a failed RPC token request leaves a content-free diagnostic', async (t) => {
  const { records, fetcher } = await signedIn(
    t,
    async () => new Response('{"error":"UNAVAILABLE"}', { status: 503 }),
  );
  await fetcher(MAINNET_RPC_URL, post);
  await until(() => records.length);
  assert.deepEqual(
    records.map((record) => [
      record.component,
      record.phase,
      record.code,
      record.level,
    ]),
    [
      [
        BUYER_RPC_ROUTE_DIAGNOSTICS.component,
        BUYER_RPC_ROUTE_DIAGNOSTICS.phases.TOKEN,
        BUYER_RPC_ROUTE_DIAGNOSTICS.codes.TOKEN_UNAVAILABLE,
        DIAGNOSTIC_LEVELS.DEBUG,
      ],
    ],
  );
  const text = JSON.stringify(records);
  for (const secret of [refreshToken, MAINNET_RPC_URL, 'UNAVAILABLE"}'])
    assert.equal(text.includes(secret), false);
});
