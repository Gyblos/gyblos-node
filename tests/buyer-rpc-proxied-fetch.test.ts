import assert from 'node:assert/strict';
import test from 'node:test';

import { proxiedRpcFetch, type RpcTokens } from '@gyblos/buyer/rpc-route';
import { BUYER_RPC_ROUTE_DIAGNOSTICS as DIAG } from '@gyblos/buyer/rpc-route-constants';
import { MAINNET_RPC_URL } from '@gyblos/config';
import { RPC_PROXY_URL } from '@gyblos/config/rpc-proxy';
import { createBuyerObservationRpc } from '@gyblos/payments-upto';

import { body, tokens, until } from './support/rpc-route';

interface Sent {
  url: string;
  auth: string | null;
  body: unknown;
}
function upstream(proxy: (init?: RequestInit) => Response | Promise<Response>) {
  const sent: Sent[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    sent.push({
      url,
      auth: new Headers(init?.headers).get('authorization'),
      body: init?.body,
    });
    if (url === RPC_PROXY_URL) return proxy(init);
    return new Response('{"jsonrpc":"2.0","id":1,"result":"public"}');
  };
  return { sent, fetcher };
}
const post = { method: 'POST', body, headers: { 'content-type': 'json' } };
const holding = (dropped: string[] = []): RpcTokens => ({
  token: () => 'tkn',
  drop: (token) => dropped.push(token),
});

void test('a public mainnet call goes to the proxy with the RPC token, and a 2xx proxy answer is final', async () => {
  const { sent, fetcher } = upstream(
    () =>
      new Response('{"jsonrpc":"2.0","id":1,"error":{"code":-32000}}', {
        status: 200,
      }),
  );
  const response = await proxiedRpcFetch(holding(), fetcher)(
    MAINNET_RPC_URL,
    post,
  );
  assert.match(await response.text(), /-32000/u);
  assert.deepEqual(sent, [{ url: RPC_PROXY_URL, auth: 'Bearer tkn', body }]);
});

void test('a proxy refusal or failure resends the same body to the public RPC, reports it without content, and a 401 drops the token', async () => {
  for (const [proxy, code] of [
    [() => new Response('{}', { status: 401 }), DIAG.codes.PROXY_REFUSED],
    [() => new Response('{}', { status: 403 }), DIAG.codes.PROXY_REFUSED],
    [() => new Response('{}', { status: 429 }), DIAG.codes.PROXY_REFUSED],
    [() => new Response('{}', { status: 502 }), DIAG.codes.PROXY_REFUSED],
    [() => new Response('{}', { status: 503 }), DIAG.codes.PROXY_REFUSED],
    [
      () => Promise.reject(new TypeError('fetch failed')),
      DIAG.codes.PROXY_UNREACHABLE,
    ],
  ] as const) {
    const { sent, fetcher } = upstream(proxy);
    const reports: unknown[] = [];
    const routed = proxiedRpcFetch(holding(), fetcher, (failure) =>
      reports.push(failure),
    );
    const response = await routed(MAINNET_RPC_URL, post);
    assert.match(await response.text(), /public/u);
    assert.deepEqual(sent[1], { url: MAINNET_RPC_URL, auth: null, body });
    assert.equal(sent.length, 2);
    assert.deepEqual(reports, [{ phase: DIAG.phases.PROXY, code }]);
  }
  const { fetcher } = upstream(() => new Response('{}', { status: 401 }));
  const dropped: string[] = [];
  await proxiedRpcFetch(holding(dropped), fetcher)(MAINNET_RPC_URL, post);
  assert.deepEqual(dropped, ['tkn']);
});

void test('a proxy that has not answered within its attempt budget falls back to the public RPC inside the caller deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sent, fetcher } = upstream(
    (init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        ),
      ),
  );
  const caller = new AbortController();
  const pending = proxiedRpcFetch(holding(), fetcher)(MAINNET_RPC_URL, {
    ...post,
    signal: caller.signal,
  });
  t.mock.timers.tick(5_000);
  const response = await pending;
  assert.match(await response.text(), /public/u);
  assert.deepEqual(
    sent.map((item) => item.url),
    [RPC_PROXY_URL, MAINNET_RPC_URL],
  );
  assert.equal(caller.signal.aborted, false);
});

void test('a transaction read, a batch, another RPC URL, no token, a non-string body or a cancelled call never reach the proxy or fall back', async () => {
  const { sent, fetcher } = upstream(() => assert.fail('no proxy'));
  const routed = proxiedRpcFetch(holding(), fetcher);
  await routed(MAINNET_RPC_URL, {
    ...post,
    body: '{"jsonrpc":"2.0","id":1,"method":"getTransaction","params":[]}',
  });
  await routed(MAINNET_RPC_URL, {
    ...post,
    body: '[{"jsonrpc":"2.0","id":1,"method":"getTransaction","params":[]}]',
  });
  await routed('https://user.example/rpc', post);
  await proxiedRpcFetch({ token: () => undefined, drop: () => {} }, fetcher)(
    MAINNET_RPC_URL,
    post,
  );
  await routed(MAINNET_RPC_URL, { ...post, body: new Uint8Array([1]) });
  assert.deepEqual(
    sent.map((item) => item.url),
    [
      MAINNET_RPC_URL,
      MAINNET_RPC_URL,
      'https://user.example/rpc',
      MAINNET_RPC_URL,
      MAINNET_RPC_URL,
    ],
  );
  const controller = new AbortController();
  const cancelled = upstream(() => {
    controller.abort();
    return Promise.reject(new DOMException('aborted', 'AbortError'));
  });
  await assert.rejects(
    proxiedRpcFetch(holding(), cancelled.fetcher)(MAINNET_RPC_URL, {
      ...post,
      signal: controller.signal,
    }),
  );
  assert.equal(cancelled.sent.length, 1);
});

void test('a signed-in mainnet buyer reads the chain through the proxy with a token from the issuer, and through the public RPC when the proxy refuses', async () => {
  for (const [status, expected] of [
    [200, RPC_PROXY_URL],
    [503, MAINNET_RPC_URL],
  ] as const) {
    const { source } = tokens();
    await until(() => source.token());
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
