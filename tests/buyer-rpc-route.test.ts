import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { sessionRequest } from '@gyblos/buyer/profile-login';
import {
  proxiedRpcFetch,
  routedRpc,
  rpcTokenSource,
} from '@gyblos/buyer/rpc-route';
import { DEVNET_USDC, MAINNET_RPC_URL } from '@gyblos/config';
import { BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import { RPC_PROXY_URL } from '@gyblos/config/rpc-proxy';
import { nodeKeySigner, setupRole } from '@gyblos/node/roles';
import { createBuyerObservationRpc } from '@gyblos/payments-upto';
import {
  buyerProofBytes,
  issueBuyerRpcAccess,
  BUYER_AUTH_ROUTES as ROUTES,
  type BuyerAuthKey,
} from '@gyblos/protocol/buyer-auth';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { bytesHex } from '@gyblos/protocol/public-validation';

const nodeId = 'ab'.repeat(32);
const refreshToken = 'cd'.repeat(32);
const clock = 1_800_000_000_000;
const pair = generateKeyPairSync('ed25519');
const key: BuyerAuthKey = {
  kid: 'test-kid',
  publicKey: Buffer.from(
    pair.publicKey.export({ format: 'jwk' }).x!,
    'base64url',
  ).toString('hex'),
};
const signer = async (bytes: Uint8Array) =>
  new Uint8Array(sign(null, bytes, pair.privateKey));
const issue = (at: number, node = nodeId) =>
  issueBuyerRpcAccess(key.kid, node, '42', at, signer);
const body = '{"jsonrpc":"2.0","id":1,"method":"getSlot","params":[]}';

function tokens(options: { node?: string; fail?: boolean } = {}) {
  const state = { now: clock, calls: [] as unknown[] };
  const source = rpcTokenSource({
    session: async () => ({ refreshToken, refreshExpiresAt: clock + 1e9 }),
    request: async (route, payload) => {
      state.calls.push([route, payload]);
      if (options.fail) throw new Error('UNAVAILABLE');
      return issue(state.now, options.node);
    },
    nodeId,
    keys: [key],
    now: () => state.now,
  });
  return { state, source };
}

void test('the RPC token comes from the issuer RPC route with the current refresh token and is reused until a minute before expiry', async () => {
  const { state, source } = tokens();
  const first = await source.token();
  assert.ok(first);
  assert.deepEqual(state.calls, [[ROUTES.RPC, { refreshToken }]]);
  state.now += 239_000;
  assert.equal(await source.token(), first);
  assert.equal(state.calls.length, 1);
  state.now += 2_000;
  const second = await source.token();
  assert.ok(second);
  assert.equal(state.calls.length, 2);
});

void test('a token for another node, a failed issue or no session gives no token and backs off', async () => {
  assert.equal(
    await tokens({ node: 'ef'.repeat(32) }).source.token(),
    undefined,
  );
  const failing = tokens({ fail: true });
  assert.equal(await failing.source.token(), undefined);
  assert.equal(await failing.source.token(), undefined);
  assert.equal(failing.state.calls.length, 1);
  const none = rpcTokenSource({
    session: async () => undefined,
    request: async () => assert.fail('no session, no request'),
    nodeId,
    keys: [key],
    now: () => clock,
  });
  assert.equal(await none.token(), undefined);
});

interface Sent {
  url: string;
  auth: string | null;
  body: unknown;
}
function upstream(proxy: () => Response | Promise<Response>) {
  const sent: Sent[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    sent.push({
      url,
      auth: new Headers(init?.headers).get('authorization'),
      body: init?.body,
    });
    if (url === RPC_PROXY_URL) return proxy();
    return new Response('{"jsonrpc":"2.0","id":1,"result":"public"}');
  };
  return { sent, fetcher };
}
const post = { method: 'POST', body, headers: { 'content-type': 'json' } };

void test('a public mainnet call goes to the proxy with the RPC token, and a 2xx proxy answer is final', async () => {
  const { sent, fetcher } = upstream(
    () =>
      new Response('{"jsonrpc":"2.0","id":1,"error":{"code":-32000}}', {
        status: 200,
      }),
  );
  const routed = proxiedRpcFetch(
    { token: async () => 'tkn', drop: () => {} },
    fetcher,
  );
  const response = await routed(MAINNET_RPC_URL, post);
  assert.match(await response.text(), /-32000/u);
  assert.deepEqual(sent, [{ url: RPC_PROXY_URL, auth: 'Bearer tkn', body }]);
});

void test('a proxy refusal or failure resends the same body to the public RPC, and a 401 drops the token', async () => {
  for (const proxy of [
    () => new Response('{}', { status: 401 }),
    () => new Response('{}', { status: 403 }),
    () => new Response('{}', { status: 429 }),
    () => new Response('{}', { status: 502 }),
    () => new Response('{}', { status: 503 }),
    () => Promise.reject(new TypeError('fetch failed')),
  ]) {
    const { sent, fetcher } = upstream(proxy);
    const dropped: string[] = [];
    const routed = proxiedRpcFetch(
      { token: async () => 'tkn', drop: (token) => dropped.push(token) },
      fetcher,
    );
    const response = await routed(MAINNET_RPC_URL, post);
    assert.match(await response.text(), /public/u);
    assert.deepEqual(sent[1], { url: MAINNET_RPC_URL, auth: null, body });
    assert.equal(sent.length, 2);
  }
  const { fetcher } = upstream(() => new Response('{}', { status: 401 }));
  const dropped: string[] = [];
  await proxiedRpcFetch(
    { token: async () => 'tkn', drop: (token) => dropped.push(token) },
    fetcher,
  )(MAINNET_RPC_URL, post);
  assert.deepEqual(dropped, ['tkn']);
});

void test('another RPC URL, no token, a non-string body or a cancelled call never reach the proxy or fall back', async () => {
  const { sent, fetcher } = upstream(() => assert.fail('no proxy'));
  const routed = proxiedRpcFetch(
    { token: async () => 'tkn', drop: () => {} },
    fetcher,
  );
  await routed('https://user.example/rpc', post);
  await proxiedRpcFetch(
    { token: async () => undefined, drop: () => {} },
    fetcher,
  )(MAINNET_RPC_URL, post);
  await routed(MAINNET_RPC_URL, { ...post, body: new Uint8Array([1]) });
  assert.deepEqual(
    sent.map((item) => item.url),
    ['https://user.example/rpc', MAINNET_RPC_URL, MAINNET_RPC_URL],
  );
  const controller = new AbortController();
  const cancelled = upstream(() => {
    controller.abort();
    return Promise.reject(new DOMException('aborted', 'AbortError'));
  });
  await assert.rejects(
    proxiedRpcFetch(
      { token: async () => 'tkn', drop: () => {} },
      cancelled.fetcher,
    )(MAINNET_RPC_URL, { ...post, signal: controller.signal }),
  );
  assert.equal(cancelled.sent.length, 1);
});

void test('a signed-in mainnet buyer reads the chain through the proxy with a token from the issuer, and through the public RPC when the proxy refuses', async () => {
  for (const [status, expected] of [
    [200, RPC_PROXY_URL],
    [503, MAINNET_RPC_URL],
  ] as const) {
    const { source } = tokens();
    const answered: string[] = [];
    const rpc = createBuyerObservationRpc(
      MAINNET_RPC_URL,
      proxiedRpcFetch(source, async (url, init) => {
        const id: unknown = JSON.parse(String(init?.body)).id;
        if (url === RPC_PROXY_URL) {
          assert.match(
            new Headers(init?.headers).get('authorization') ?? '',
            /^Bearer ey/u,
          );
          if (status !== 200) return new Response('{}', { status });
        }
        answered.push(url);
        return Response.json({ jsonrpc: '2.0', id, result: 7 });
      }),
    );
    assert.equal(await rpc.getSlot().send(), 7n);
    assert.deepEqual(answered, [expected]);
  }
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

void test('a signed-in buyer startup routes mainnet reads through the proxy with a token the issuer gives its node for the stored session', async (t) => {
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
        return Response.json(
          await issueBuyerRpcAccess(
            key.kid,
            role.nodeId,
            '42',
            Date.now(),
            signer,
          ),
        );
      return new Response('{"jsonrpc":"2.0","id":1,"result":7}');
    },
  );
  const fetcher = routedRpc(
    {
      read: async () => ({
        session: { refreshToken, refreshExpiresAt: Date.now() + 60_000 },
      }),
    },
    role,
    [key],
  );
  const response = await fetcher(MAINNET_RPC_URL, post);
  assert.equal((await response.json()).result, 7);
  assert.deepEqual(
    sent.map(([url]) => url),
    [new URL(ROUTES.RPC, BUYER_AUTH_ORIGIN).href, RPC_PROXY_URL],
  );
  assert.match(sent[1]![1] ?? '', /^Bearer ey/u);
});
