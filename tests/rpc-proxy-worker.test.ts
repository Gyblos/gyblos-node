import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';

import {
  RPC_PROXY_CODES as CODE,
  RPC_PROXY_LIMITS as LIMIT,
  RPC_PROXY_METHODS as METHODS,
} from '@gyblos/config/rpc-proxy';
import {
  issueBuyerAccess,
  type BuyerAuthKey,
} from '@gyblos/protocol/buyer-auth';
import { createRpcProxyApp, type RpcProxyDeps } from '@gyblos/rpc-proxy/app';

const nodeId = 'de'.repeat(32);
const clock = 1_800_000_000_000;
const url = 'https://rpc.gyblos.com/v1/mainnet';
const upstreamUrl = 'https://provider.example/v2/secret-key-value';
const answer = '{"jsonrpc":"2.0","id":7,"result":12345}';

interface Call {
  url: string;
  init: RequestInit;
}

function fixture(overrides: Partial<RpcProxyDeps> = {}) {
  const pair = generateKeyPairSync('ed25519');
  const jwk = pair.publicKey.export({ format: 'jwk' });
  const key: BuyerAuthKey = {
    kid: 'test-kid',
    publicKey: Buffer.from(jwk.x!, 'base64url').toString('hex'),
  };
  const signer = async (bytes: Uint8Array) =>
    new Uint8Array(sign(null, bytes, pair.privateKey));
  const calls: Call[] = [];
  const allow = { limit: async () => ({ success: true }) };
  const deps: RpcProxyDeps = {
    config: { upstreamUrl, dailyCap: 1000 },
    keys: [key],
    limiters: { ip: allow, node: allow },
    budget: { take: async () => true },
    upstream: async (target, init) => {
      calls.push({ url: target, init });
      return new Response(answer, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    now: () => clock,
    ...overrides,
  };
  async function token(at = clock, node = nodeId) {
    return (await issueBuyerAccess(key.kid, node, at, signer)).accessToken;
  }
  function call(
    body: unknown,
    options: { auth?: string | null; ip?: string; text?: string } = {},
  ) {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'cf-connecting-ip': options.ip ?? '203.0.113.5',
    };
    if (options.auth !== null)
      headers.authorization = `Bearer ${options.auth ?? ''}`;
    return new Request(url, {
      method: 'POST',
      headers,
      body: options.text ?? JSON.stringify(body),
    });
  }
  return {
    app: (override: Partial<RpcProxyDeps> = {}) =>
      createRpcProxyApp({ ...deps, ...override }),
    deps,
    calls,
    token,
    call,
  };
}

const single = (method: string, id = 7, params: unknown[] = []) => ({
  jsonrpc: '2.0',
  id,
  method,
  params,
});

async function body(response: Response) {
  return response.text();
}

void test('a request without a session token is refused before any provider call', async () => {
  const { app, calls, call } = fixture();
  const response = await app().fetch(call(single('getSlot'), { auth: null }));
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: CODE.UNAUTHORIZED });
  assert.equal(calls.length, 0);
});

void test('a token signed by a key the Worker does not pin is refused', async () => {
  const other = generateKeyPairSync('ed25519');
  const { app, calls, call, deps } = fixture();
  const forged = await issueBuyerAccess(
    'test-kid',
    nodeId,
    clock,
    async (bytes) => new Uint8Array(sign(null, bytes, other.privateKey)),
  );
  const response = await app({ keys: deps.keys }).fetch(
    call(single('getSlot'), { auth: forged.accessToken }),
  );
  assert.equal(response.status, 401);
  assert.equal(calls.length, 0);
});

void test('an expired token is refused', async () => {
  const { app, calls, call, token } = fixture();
  const stale = await token(clock - 6 * 60 * 1000);
  const response = await app().fetch(call(single('getSlot'), { auth: stale }));
  assert.equal(response.status, 401);
  assert.equal(calls.length, 0);
});

void test('an allowed call is forwarded unchanged and its answer is returned unchanged', async () => {
  const { app, calls, call, token } = fixture();
  const payload = single('getSlot');
  const response = await app().fetch(call(payload, { auth: await token() }));
  assert.equal(response.status, 200);
  assert.equal(await body(response), answer);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, upstreamUrl);
  assert.equal(calls[0]!.init.body, JSON.stringify(payload));
  const headers = new Headers(calls[0]!.init.headers);
  assert.equal(headers.has('authorization'), false);
});

void test('a method outside the allow-list is refused with no provider call', async () => {
  const { app, calls, call, token } = fixture();
  const response = await app().fetch(
    call(single('getProgramAccounts'), { auth: await token() }),
  );
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: CODE.METHOD_DENIED });
  assert.equal(calls.length, 0);
});

void test('a batch is checked call by call, and one denied call refuses the whole batch', async () => {
  const { app, calls, call, token } = fixture();
  const response = await app().fetch(
    call([single('getSlot', 1), single('getProgramAccounts', 2)], {
      auth: await token(),
    }),
  );
  assert.equal(response.status, 403);
  assert.equal(calls.length, 0);
});

void test('a batch over the call limit is refused as invalid', async () => {
  const { app, calls, call, token } = fixture();
  const many = Array.from({ length: LIMIT.maxBatch + 1 }, (_, index) =>
    single('getSlot', index),
  );
  const response = await app().fetch(call(many, { auth: await token() }));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: CODE.INVALID });
  assert.equal(calls.length, 0);
});

void test('a body over the size limit is refused as invalid', async () => {
  const { app, calls, call, token } = fixture();
  const response = await app().fetch(
    call(undefined, {
      auth: await token(),
      text: 'x'.repeat(LIMIT.maxBodyBytes + 1),
    }),
  );
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: CODE.INVALID });
  assert.equal(calls.length, 0);
});

void test('an IP over its limit is answered 429 without a provider call', async () => {
  const { app, calls, call, token, deps } = fixture();
  const response = await app({
    limiters: {
      ip: { limit: async () => ({ success: false }) },
      node: deps.limiters.node,
    },
  }).fetch(call(single('getSlot'), { auth: await token() }));
  assert.equal(response.status, 429);
  assert.deepEqual(await response.json(), { error: CODE.RATE_LIMITED });
  assert.equal(calls.length, 0);
});

void test('a buyer node over its limit is answered 429, keyed by the verified node id', async () => {
  const { app, calls, call, token, deps } = fixture();
  const nodeKeys: string[] = [];
  const response = await app({
    limiters: {
      ip: deps.limiters.ip,
      node: {
        limit: async ({ key }) => {
          nodeKeys.push(key);
          return { success: false };
        },
      },
    },
  }).fetch(call(single('getSlot'), { auth: await token() }));
  assert.equal(response.status, 429);
  assert.deepEqual(nodeKeys, [nodeId]);
  assert.equal(calls.length, 0);
});

void test('the global daily cap refuses calls with 503 and no provider call', async () => {
  const { app, calls, call, token } = fixture();
  const response = await app({ budget: { take: async () => false } }).fetch(
    call(single('getSlot'), { auth: await token() }),
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: CODE.CAP_REACHED });
  assert.equal(calls.length, 0);
});

void test('a provider failure or non-2xx answer is 502 without echoing the provider', async () => {
  const { app, call, token } = fixture();
  const thrown = await app({
    upstream: async () => {
      throw new Error(`failed at ${upstreamUrl}`);
    },
  }).fetch(call(single('getSlot'), { auth: await token() }));
  const thrownText = await body(thrown);
  assert.equal(thrown.status, 502);
  assert.equal(
    thrownText,
    JSON.stringify({ error: CODE.UPSTREAM_UNAVAILABLE }),
  );
  assert.equal(thrownText.includes('secret-key-value'), false);

  const refused = await app({
    upstream: async () =>
      new Response('denied for secret-key-value', { status: 429 }),
  }).fetch(call(single('getSlot'), { auth: await token() }));
  assert.equal(refused.status, 502);
  assert.equal((await body(refused)).includes('secret-key-value'), false);
});

void test('a failed send is never retried by the Worker', async () => {
  const { app, call, token, calls } = fixture({
    upstream: async (target, init) => {
      calls.push({ url: target, init });
      throw new Error('network');
    },
  });
  const response = await app().fetch(
    call(single('sendTransaction', 9, ['AAAA']), { auth: await token() }),
  );
  assert.equal(response.status, 502);
  assert.equal(calls.length, 1);
});

void test('getGenesisHash is memoized, and the caller id is echoed on each answer', async () => {
  const { app, calls, call, token } = fixture({
    upstream: async (target, init) => {
      calls.push({ url: target, init });
      return new Response(
        '{"jsonrpc":"2.0","id":1,"result":"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"}',
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });
  const proxy = app();
  const first = await proxy.fetch(
    call(single('getGenesisHash', 1), { auth: await token() }),
  );
  const second = await proxy.fetch(
    call(single('getGenesisHash', 42), { auth: await token() }),
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(await second.json(), {
    jsonrpc: '2.0',
    id: 42,
    result: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
  });
  assert.equal(first.status, 200);
});

void test('a Worker without its provider configuration answers 503 UNAVAILABLE', async () => {
  const { app, call, token } = fixture();
  const response = await app({ config: null }).fetch(
    call(single('getSlot'), { auth: await token() }),
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: CODE.UNAVAILABLE });
});

void test('the allow-list covers every method the buyer and the identity read send', () => {
  for (const method of [
    'getAccountInfo',
    'getMultipleAccounts',
    'getBalance',
    'getLatestBlockhash',
    'getSlot',
    'getEpochInfo',
    'getSignatureStatuses',
    'getSignaturesForAddress',
    'getTransaction',
    'getGenesisHash',
    'getMinimumBalanceForRentExemption',
    'getFeeForMessage',
    'simulateTransaction',
    'sendTransaction',
  ])
    assert.ok((METHODS as readonly string[]).includes(method), method);
  assert.equal(
    (METHODS as readonly string[]).includes('getProgramAccounts'),
    false,
  );
});
