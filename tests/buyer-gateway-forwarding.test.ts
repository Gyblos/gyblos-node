import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { ClientRequest, request, Server, ServerResponse } from 'node:http';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import * as buyerCatalog from '@gyblos/buyer/constants';
import { startBuyerGateway } from '@gyblos/buyer/gateway-startup';
import { ROUTES } from '@gyblos/config';
import { FREE_EXECUTION } from '@gyblos/protocol/constants';

import {
  gatewayLatch,
  syntheticBuyer,
  UPSTREAM_MODES,
} from './support/buyer-gateway-upstream';

async function fixture(
  t: test.TestContext,
  verifyMs = 30_000,
  deadlines?: { headersMs?: number; requestMs?: number; writeStallMs?: number },
) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-gateway-forward-'));
  const upstream = await syntheticBuyer();
  const gateway = await startBuyerGateway({
    environment: { GYBLOS_HOME: directory },
    port: 0,
    upstreamPort: upstream.port,
    timing: { verifyMs, writeStallMs: 60, ...deadlines },
  });
  t.after(async () => {
    gateway.force();
    await gateway.close();
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { gateway, upstream };
}

const key = 'gyb_' + 'D'.repeat(43);

void test('raw duplicate credential lines are refused before probing or reading a body', async (t) => {
  const { gateway, upstream } = await fixture(t);
  for (const name of ['authorization', 'x-api-key']) {
    const value = name === 'authorization' ? 'bEaReR ' + key : key;
    await new Promise<void>((resolve, reject) => {
      const outgoing = request(
        gateway.url + '/v1/messages/count_tokens',
        {
          method: 'POST',
          headers: { [name]: [value, value], 'content-length': 500 },
        },
        (incoming) => {
          const chunks: Buffer[] = [];
          incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
          incoming.once('end', () => {
            try {
              assert.equal(incoming.statusCode, 401);
              assert.equal(incoming.headers.connection, 'close');
              assert.equal(incoming.headers['www-authenticate'], 'Bearer');
              assert.match(
                Buffer.concat(chunks).toString(),
                /authentication_error/,
              );
              resolve();
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      outgoing.once('error', reject);
      outgoing.flushHeaders();
    });
  }
  assert.equal(upstream.received.length, 1);
});

void test('all five exact routes pass and a body above the buyer cap never reaches it', async (t) => {
  const { gateway, upstream } = await fixture(t);
  const headers = { authorization: 'bEaReR ' + key };
  for (const [method, path] of [
    ['GET', '/v1/models'],
    ['POST', '/v1/chat/completions'],
    ['POST', '/v1/responses'],
    ['POST', '/v1/messages'],
    ['POST', '/v1/messages/count_tokens'],
  ] as const) {
    const result = await fetch(gateway.url + path + '?ignored=1', {
      method,
      headers,
    });
    assert.equal(result.status, 200);
    await result.arrayBuffer();
    assert.equal(upstream.forwarded().at(-1)?.url, path);
  }
  const before = upstream.received.length;
  for (const path of [
    '/v1/models/',
    '//v1/models',
    '/v1/%6dodels',
    '/V1/models',
    '/models',
  ]) {
    const result = await fetch(gateway.url + path, { headers });
    assert.equal(result.status, 404);
    await result.arrayBuffer();
  }
  const large = await fetch(gateway.url + '/v1/messages', {
    method: 'POST',
    headers,
    body: Buffer.alloc(FREE_EXECUTION.requestBytes + 1),
  });
  assert.equal(large.status, 413);
  assert.equal(upstream.received.length, before);
});

void test('periodic verification closes and restores admission without a keyed request', async (t) => {
  const { gateway, upstream } = await fixture(t, 50);
  for (const [mode, status] of [
    [UPSTREAM_MODES.FREE, 503],
    [UPSTREAM_MODES.PAID, 200],
  ] as const) {
    upstream.setMode(mode);
    const deadline = performance.now() + 5_000;
    for (;;) {
      const response = await fetch(gateway.url + '/healthz');
      assert.equal(await response.text(), '');
      if (response.status === status) break;
      assert.ok(performance.now() < deadline);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  assert.equal(upstream.forwarded().length, 0);
});

async function listener(t: test.TestContext) {
  const original = Server.prototype.listen;
  const settings: Server[] = [];
  t.mock.method(
    Server.prototype,
    'listen',
    function (this: Server, ...args: unknown[]) {
      settings.push(this);
      return Reflect.apply(original, this, args);
    },
  );
  const { gateway } = await fixture(t);
  const server = settings.find((entry) => {
    const address = entry.address();
    return (
      address && typeof address !== 'string' && address.port === gateway.port
    );
  });
  assert.ok(server);
  return { server, gateway };
}

void test('the gateway retains all headers inside its byte limit for credential and Origin checks', async (t) => {
  const { server, gateway } = await listener(t);
  assert.equal(server.maxHeadersCount, 0);
  const capture = gatewayLatch<string[]>();
  server.prependOnceListener('request', (incoming) =>
    capture.resolve(incoming.rawHeaders),
  );
  await new Promise<void>((resolve, reject) => {
    const outgoing = request(
      gateway.url + '/healthz',
      {
        headers: {
          'x-test': Array<string>(1000).fill('a'),
          'x-last': 'present',
        },
      },
      (incoming) => {
        incoming.on('end', resolve);
        incoming.on('error', reject);
        incoming.resume();
      },
    );
    outgoing.on('error', reject).end();
  });
  assert.ok((await capture.promise).includes('present'));
});

void test('only the gateway body timer owns the body deadline and native header checks run promptly', async (t) => {
  const { server } = await listener(t);
  assert.equal(server.requestTimeout, 0);
  assert.ok(
    'connectionsCheckingInterval' in server &&
      typeof server.connectionsCheckingInterval === 'number' &&
      server.connectionsCheckingInterval <= 1000,
  );
});

void test('unknown expectations pass through gateway routing', async (t) => {
  const { gateway, upstream } = await fixture(t);
  await new Promise<void>((resolve, reject) => {
    const outgoing = request(
      gateway.url + '/unknown',
      { headers: { expect: 'custom' } },
      (incoming) => {
        incoming.resume();
        incoming.once('end', () => resolve());
        try {
          assert.equal(incoming.statusCode, 404);
          assert.equal(incoming.headers.connection, 'close');
          assert.equal(upstream.received.length, 1);
        } catch (error) {
          reject(error);
        }
      },
    );
    outgoing.on('error', reject).end();
  });
});

void test('health closes a connection carrying a framed body', async (t) => {
  const { gateway } = await fixture(t);
  await new Promise<void>((resolve, reject) => {
    const outgoing = request(
      gateway.url + '/healthz',
      { headers: { 'content-length': '1' } },
      (incoming) => {
        incoming.resume();
        incoming.once('end', () => resolve());
        try {
          assert.equal(incoming.headers.connection, 'close');
        } catch (error) {
          reject(error);
        }
      },
    );
    outgoing.on('error', reject).end('a');
  });
});

void test('the gateway route catalog stays in sync with buyer data routes', () => {
  const routes = buyerCatalog.GATEWAY_ROUTES;
  assert.deepEqual(
    routes.map((route) => route.path).sort(),
    [ROUTES.inference, ...Object.values(buyerCatalog.CHAT_ROUTES)].sort(),
  );
  for (const route of routes) {
    assert.equal(
      route.method,
      route.path === buyerCatalog.CHAT_ROUTES.models ? 'GET' : 'POST',
    );
    assert.equal(
      route.inference,
      route.path !== buyerCatalog.CHAT_ROUTES.models &&
        route.path !== buyerCatalog.CHAT_ROUTES.countTokens,
    );
  }
});

void test('a held request recovers on its own verification after periodic failure', async (t) => {
  let periodic: NodeJS.Timeout | undefined;
  const interval = globalThis.setInterval;
  t.mock.method(globalThis,'setInterval',(callback: () => void, ms: number) => {
    const timer = interval(callback,ms);
    if(ms === 800) periodic = timer;
    return timer;
  });
  const { gateway, upstream } = await fixture(t, 800);
  await upstream.close();
  const response = fetch(gateway.url + '/v1/models', {
    headers: { 'x-api-key': key },
  });
  const deadline = performance.now() + 5000;
  for (;;) {
    const health = await fetch(gateway.url + '/healthz');
    await health.text();
    if (health.status === 503) break;
    assert.ok(performance.now() < deadline);
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.ok(periodic);
  clearInterval(periodic);
  const restored = await syntheticBuyer({ port: upstream.port });
  t.after(() => restored.close());
  const result = await response;
  assert.equal(result.status, 200);
  await result.text();
  assert.equal(restored.forwarded().length, 1);
});

function stallFinalWrite(t:test.TestContext, port:number) {
  let stalled: ServerResponse | undefined;
  const originalWrite = ServerResponse.prototype.write;
  t.mock.method(
    ServerResponse.prototype,
    'write',
    function (this: ServerResponse, ...args: unknown[]) {
      const value = Reflect.apply(originalWrite, this, args);
      if (stalled || this.socket?.localPort !== port) return value;
      stalled = this;
      return false;
    },
  );
  const originalEnd = ServerResponse.prototype.end;
  t.mock.method(
    ServerResponse.prototype,
    'end',
    function (this: ServerResponse, ...args: unknown[]) {
      return this === stalled ? this : Reflect.apply(originalEnd, this, args);
    },
  );
  return () => stalled;
}

void test('a final buffered write retains its downstream stall deadline after buyer completion', async (t) => {
  const { gateway } = await fixture(t);
  const stalled = stallFinalWrite(t,gateway.port);
  const result = await fetch(gateway.url + '/v1/models', {
    headers: { 'x-api-key': key },
  });
  assert.equal(result.status, 200);
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.ok(stalled()?.destroyed);
});

void test('buyer completion releases dispatch capacity and permits drain with a pending final client write', async (t) => {
  const prior = buyerCatalog.GATEWAY_LIMITS.keyInflight;
  Object.assign(buyerCatalog.GATEWAY_LIMITS,{keyInflight:1});
  t.after(()=>{Object.assign(buyerCatalog.GATEWAY_LIMITS,{keyInflight:prior});});
  const {gateway,upstream} = await fixture(t,30000,{writeStallMs:10000});
  const stalled = stallFinalWrite(t,gateway.port);
  const closed = gatewayLatch<void>();
  const emit = ClientRequest.prototype.emit;
  t.mock.method(ClientRequest.prototype,'emit',function(this:ClientRequest, event:string | symbol, ...args:unknown[]) {
    const result = Reflect.apply(emit,this,[event,...args]);
    if(event === 'close' && this.path === '/v1/messages') closed.resolve();
    return result;
  });
  const post = () => fetch(gateway.url+'/v1/messages',{method:'POST',headers:{'x-api-key':key},body:'a'});
  const first = await post();
  assert.equal(first.status,200);
  await closed.promise;
  assert.equal(stalled()?.destroyed,false);
  const second = await post();
  assert.equal(second.status,200);
  await second.text();
  assert.equal(upstream.forwarded().length,2);
  let forced = false;
  const watchdog = setTimeout(()=>{forced = true;gateway.force();},1000);
  try {await gateway.close();} finally {clearTimeout(watchdog);}
  assert.equal(forced,false);
});

void test('header expiry is native and a body timeout after complete headers is coded', async (t) => {
  const { gateway, upstream } = await fixture(t, 30000, {
    headersMs: 150,
    requestMs: 120,
  });
  const exchange = (text: string) =>
    new Promise<string>((resolve, reject) => {
      const socket = createConnection(gateway.port, '127.0.0.1', () =>
        socket.write(text),
      );
      let reply = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => {
        reply += chunk;
      });
      socket.once('error', reject);
      socket.once('close', () => resolve(reply));
    });
  const header = await exchange('GET /healthz HTTP/1.1\r\n');
  assert.match(header, /^HTTP\/1\.1 408 /);
  assert.doesNotMatch(header, /GATEWAY_REQUEST_TIMEOUT/);
  const body = await exchange(
    'POST /v1/messages HTTP/1.1\r\nHost: localhost\r\nx-api-key: ' +
      key +
      '\r\nContent-Length: 1\r\n\r\n',
  );
  assert.match(body, /^HTTP\/1\.1 408 /);
  assert.match(body, /GATEWAY_REQUEST_TIMEOUT/);
  assert.equal(upstream.forwarded().length, 0);
});
