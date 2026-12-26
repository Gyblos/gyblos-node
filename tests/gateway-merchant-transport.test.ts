import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { test, type TestContext } from 'node:test';

import {
  MERCHANT_PATHS,
  merchantClient,
  merchantServer,
  type MerchantPath,
} from '@gyblos/gateway/merchant-transport';

const origin = 'https://operator.example.test';
const secret = () => randomBytes(32).toString('base64url');
const path = '/v1/merchant/execute';
const tooBig = 512 * 1024 + 8192 + 1;
const overAnswer = 4 * 1024 * 1024 + 1;
const json = 'application/json';
const stream = 'text/event-stream';
const encode = (text: string) => new TextEncoder().encode(text);
const ok = { result: 'accepted' };

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fixture(
  t: TestContext,
  handler: (request: Request) => Promise<Response>,
  onFailure?: () => void,
) {
  const token = secret();
  const server = await merchantServer({ port: 0, token, onFailure }, handler);
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.port;
  const post = (
    body: string,
    headers: Record<string, string> = {},
    route: string = path,
  ) =>
    fetch(url + route, {
      method: 'POST',
      body,
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': json,
        ...headers,
      },
    });
  const client = merchantClient({ origin, token }, async (resource, init) => {
    const request = new Request(resource, init);
    assert.equal(new URL(request.url).origin, origin);
    return fetch(url + new URL(request.url).pathname, {
      method: request.method,
      headers: request.headers,
      body: await request.arrayBuffer(),
      signal: request.signal,
    });
  });
  return { token, server, url, post, client };
}

void test(
  'closing the merchant listener lets an admitted execution finish',
  { timeout: 10000 },
  async (t) => {
    const started = latch();
    const release = latch();
    const { server, post } = await fixture(t, async (request) => {
      started.resolve();
      await release.promise;
      request.signal.throwIfAborted();
      return Response.json(ok);
    });
    const pending = post('{}');
    await started.promise;
    const closing = server.close();
    assert.equal(server.close(), closing);
    release.resolve();
    const response = await pending;
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), ok);
    await closing;
  },
);

void test('merchant API only accepts exact HTTPS origins and unambiguous scoped credentials', async () => {
  const token = secret();
  for (const target of [
    'http://merchant.example.test',
    origin + '/',
    origin + '/extra',
    origin + '?x=1',
    origin + '#path',
    'https://user@operator.example.test',
    'invalid',
  ]) {
    assert.throws(
      () => merchantClient({ origin: target, token }),
      /configuration_error/,
    );
  }
  for (const bad of [
    '',
    'short',
    token + ' ',
    token + '\n',
    'a'.repeat(1025),
  ]) {
    assert.throws(
      () => merchantClient({ origin, token: bad }),
      /configuration_error/,
    );
    await assert.rejects(
      merchantServer({ port: 0, token: bad }, async () => Response.json(ok)),
      /configuration_error/,
    );
  }
  for (const port of [-1, 65536, 2.2, Number.NaN])
    await assert.rejects(
      merchantServer({ port, token }, async () => Response.json(ok)),
      /configuration_error/,
    );
});

void test('merchant client sends only the transport token to the configured origin and does not follow redirects', async () => {
  const token = secret();
  const seen: Request[] = [];
  const client = merchantClient({ origin, token }, async (resource, init) => {
    const request = new Request(resource, init);
    seen.push(request);
    return Response.json(ok, {
      status: 202,
      headers: { 'set-cookie': 'hidden', 'x-local': 'private' },
    });
  });
  const signal = AbortSignal.timeout(5000);
  const reply = await client(MERCHANT_PATHS.OPEN, { id: 1 }, signal);
  assert.equal(reply.status, 202);
  assert.equal(reply.headers.get('set-cookie'), null);
  assert.equal(reply.headers.get('x-local'), null);
  assert.deepEqual(await reply.json(), ok);
  const request = seen[0];
  assert.ok(request);
  assert.equal(request.method, 'POST');
  assert.equal(request.url, origin + '/v1/merchant/open');
  assert.equal(request.redirect, 'error');
  assert.equal(request.credentials, 'omit');
  assert.equal(request.headers.get('authorization'), 'Bearer ' + token);
  assert.equal(request.headers.get('content-type'), json);
  assert.deepEqual(await request.json(), { id: 1 });
  await assert.rejects(
    client(MERCHANT_PATHS.EXECUTE, { data: 'a'.repeat(tooBig) }, signal),
    /request_too_large/,
  );
  await assert.rejects(
    client(MERCHANT_PATHS.OPEN, {}, AbortSignal.abort()),
    /upstream_interrupted/,
  );
  for (const malformed of [
    { toJSON: () => undefined },
    { toJSON: () => [] },
    { id: 1n },
  ]) {
    await assert.rejects(client(MERCHANT_PATHS.APPROVE, malformed, signal), {
      message: 'invalid_request',
    });
  }
  assert.equal(seen.length, 1);
  for (const response of [
    Response.redirect(origin + '/signin'),
    new Response('private'),
    new Response('private', { headers: { 'content-type': stream } }),
  ]) {
    const alternate = merchantClient({ origin, token }, async () => response);
    await assert.rejects(
      alternate(MERCHANT_PATHS.FINISH, {}, signal),
      /upstream_interrupted/,
    );
  }
  const unavailable = merchantClient({ origin, token }, async () => {
    throw Error('secret-canary');
  });
  await assert.rejects(unavailable(MERCHANT_PATHS.RESERVE, {}, signal), {
    message: 'upstream_interrupted',
  });
});

void test('merchant server authenticates before body handling and delivers an isolated Request per route', async (t) => {
  const received: string[] = [];
  const { url, post, token, client } = await fixture(t, async (request) => {
    assert.equal(request.method, 'POST');
    assert.deepEqual([...request.headers.keys()], ['content-type']);
    assert.deepEqual(await request.json(), { id: 1 });
    received.push(new URL(request.url).pathname);
    return Response.json(ok, {
      status: 202,
      headers: { 'set-cookie': 'hidden', 'x-local': 'private' },
    });
  });
  const body = JSON.stringify({ id: 1 });
  assert.equal((await fetch(url + path)).status, 404);
  for (const wrong of [
    path + '?query=1',
    path + '/extra',
    '/v1/chat/completions',
    '/unknown',
  ]) {
    const res = await post(body, {}, wrong);
    assert.equal(res.status, 404);
  }
  for (const authorization of ['', 'bearer ' + token, 'Bearer ' + secret()]) {
    assert.equal((await post('not-json', { authorization })).status, 401);
  }
  assert.equal(
    (await post(body, { 'content-type': 'text/plain' })).status,
    415,
  );
  assert.equal((await post(body, { 'content-encoding': 'gzip' })).status, 415);
  for (const malformed of ['', '[]', 'null', '{', '1']) {
    assert.equal((await post(malformed)).status, 400);
  }
  assert.equal((await post('x'.repeat(tooBig))).status, 413);
  assert.deepEqual(received, []);
  const accepted = await post(body, {
    cookie: 'private',
    'x-api-key': 'not-forwarded',
  });
  assert.equal(accepted.status, 202);
  assert.equal(accepted.headers.get('set-cookie'), null);
  assert.equal(accepted.headers.get('x-local'), null);
  assert.deepEqual(await accepted.json(), ok);
  const paths: MerchantPath[] = Object.values(MERCHANT_PATHS);
  for (const route of paths) {
    const res = await client(route, { id: 1 }, AbortSignal.timeout(5000));
    assert.equal(res.status, 202);
    assert.deepEqual(await res.json(), ok);
  }
  assert.deepEqual(received, [path, ...paths]);
});

void test('chunked upload bounds and loopback Host checks hold before dispatch', async (t) => {
  let calls = 0;
  const { url, token } = await fixture(t, async () => {
    calls++;
    return Response.json(ok);
  });
  const send = (host: string, body: string) =>
    new Promise<number | undefined>((resolve, reject) => {
      const req = httpRequest(
        url + path,
        {
          method: 'POST',
          headers: {
            host,
            authorization: 'Bearer ' + token,
            'content-type': json,
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on('error', reject);
      req.write(body);
      req.end();
    });
  assert.equal(await send('merchant.example.test', '{}'), 421);
  assert.equal(await send(new URL(url).host, 'x'.repeat(tooBig)), 413);
  assert.equal(calls, 0);
});

void test(
  'merchant streams relay bytes before completion and abort the seller when a client disconnects',
  { timeout: 10000 },
  async (t) => {
    const stopped = latch();
    const cancelled = latch();
    const { client } = await fixture(t, async (request) => {
      request.signal.addEventListener('abort', () => stopped.resolve(), {
        once: true,
      });
      return new Response(
        new ReadableStream({
          start(out) {
            out.enqueue(encode('data: first\n\n'));
          },
          cancel() {
            cancelled.resolve();
          },
        }),
        { headers: { 'content-type': stream + '; charset=utf-8' } },
      );
    });
    const result = await client(
      MERCHANT_PATHS.EXECUTE,
      { id: 1 },
      AbortSignal.timeout(5000),
    );
    assert.equal(result.headers.get('content-type'), stream);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    const reader = result.body?.getReader();
    assert.ok(reader);
    const chunk = await reader.read();
    assert.equal(new TextDecoder().decode(chunk.value), 'data: first\n\n');
    await reader.cancel();
    await Promise.all([stopped.promise, cancelled.promise]);
  },
);

void test('merchant client bounds streaming bytes, cancels oversized sources and redacts failures', async () => {
  const token = secret();
  const called = latch();
  const client = merchantClient(
    { origin, token },
    async () =>
      new Response(
        new ReadableStream({
          start(out) {
            out.enqueue(new Uint8Array(overAnswer));
          },
          cancel() {
            called.resolve();
          },
        }),
        { headers: { 'content-type': stream } },
      ),
  );
  const reply = await client(
    MERCHANT_PATHS.EXECUTE,
    {},
    AbortSignal.timeout(5000),
  );
  await assert.rejects(reply.text(), /request_too_large/);
  await called.promise;
  const broken = merchantClient(
    { origin, token },
    async () =>
      new Response(
        new ReadableStream({
          pull() {
            throw Error('secret-canary');
          },
        }),
        { headers: { 'content-type': stream } },
      ),
  );
  const fail = await broken(
    MERCHANT_PATHS.EXECUTE,
    {},
    AbortSignal.timeout(5000),
  );
  await assert.rejects(fail.text(), { message: 'upstream_interrupted' });
});

void test('merchant failures expose no thrown payload and diagnostics cannot change the response', async (t) => {
  let called = 0;
  const { post } = await fixture(
    t,
    async () => {
      throw Error('secret-canary');
    },
    () => {
      called++;
      if (called === 1) throw Error('diagnostic-canary');
      return Promise.reject(Error('diagnostic-canary'));
    },
  );
  const response = await post('{}');
  assert.equal(response.status, 500);
  assert.equal(called, 1);
  assert.doesNotMatch(await response.text(), /canary/);
  assert.equal((await post('{}')).status, 500);
  assert.equal(called, 2);
});

void test(
  'independent merchant streams preserve request identity across out-of-order completion',
  { timeout: 30000 },
  async (t) => {
    const finish: (() => void)[] = [];
    const { client } = await fixture(t, async (request) => {
      const data = await request.text();
      return new Response(
        new ReadableStream({
          start(out) {
            out.enqueue(encode('data: '));
            finish.push(() => {
              out.enqueue(encode(data + '\n\n'));
              out.close();
            });
          },
        }),
        { headers: { 'content-type': stream } },
      );
    });
    const calls = Array.from({ length: 16 }, (_, id) => ({ id }));
    const pending = await Promise.all(
      calls.map((body) =>
        client(MERCHANT_PATHS.EXECUTE, body, AbortSignal.timeout(20000)),
      ),
    );
    assert.equal(finish.length, calls.length);
    for (const end of finish.reverse()) end();
    assert.deepEqual(
      await Promise.all(pending.map((reply) => reply.text())),
      calls.map((item) => 'data: ' + JSON.stringify(item) + '\n\n'),
    );
  },
);
