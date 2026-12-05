import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { PORTAL_STARTUP_CODES } from '@gyblos/buyer/portal-constants';
import {
  BuyerPortalStartupError,
  startBuyerPortal,
} from '@gyblos/buyer/portal-startup';
import { buyerPortalStatus } from '@gyblos/buyer/portal-status';

import {
  syntheticBuyer,
  unusedPort,
  UPSTREAM_MODES,
} from './support/buyer-portal-upstream';

const CLEANUPS = new WeakMap<test.TestContext, (() => unknown)[]>();
function defer(t: test.TestContext, cleanup: () => unknown) {
  let list = CLEANUPS.get(t);
  if (!list) {
    const created: (() => unknown)[] = [];
    list = created;
    CLEANUPS.set(t, created);
    t.after(async () => {
      for (const step of created.reverse()) await step();
    });
  }
  list.push(cleanup);
}

async function home(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-portal-'));
  defer(t, () => rm(directory, { recursive: true, force: true }));
  return { GYBLOS_HOME: directory };
}

async function startupCode(start: Promise<unknown>) {
  try {
    await start;
  } catch (error) {
    assert.ok(error instanceof BuyerPortalStartupError);
    return error.code;
  }
  assert.fail('the portal started');
}

void test('the portal answers /healthz and 404s every other path on loopback', async (t) => {
  const environment = await home(t);
  const upstream = await syntheticBuyer();
  defer(t, () => upstream.close());
  const portal = await startBuyerPortal({
    environment,
    port: 0,
    upstreamPort: upstream.port,
  });
  defer(t, () => portal.close());
  assert.match(portal.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const health = await fetch(`${portal.url}/healthz`);
  assert.equal(health.status, 200);
  assert.equal(await health.text(), '');
  const query = await fetch(portal.url + '/healthz?x=1');
  assert.equal(query.status, 200);
  assert.equal(await query.text(), '');
  for (const [method, path] of [
    ['GET', '/'],
    ['POST', '/healthz'],
    ['GET', '/v1/gyblos/status'],
  ] as const) {
    const response = await fetch(`${portal.url}${path}`, { method });
    assert.equal(response.status, 404, `${method} ${path}`);
    const body = (await response.json()) as { error: { code: string } };
    assert.equal(body.error.code, 'PORTAL_NOT_FOUND');
  }
  assert.equal(upstream.forwarded().length, 0);
});

void test('status reports a running portal and nothing once it stopped', async (t) => {
  const environment = await home(t);
  assert.deepEqual(await buyerPortalStatus(environment), { running: false });
  const upstream = await syntheticBuyer();
  defer(t, () => upstream.close());
  const portal = await startBuyerPortal({
    environment,
    port: 0,
    upstreamPort: upstream.port,
  });
  defer(t, () => portal.close());
  assert.deepEqual(await buyerPortalStatus(environment), {
    running: true,
    ready: true,
    draining: false,
    inFlight: 0,
    port: portal.port,
    upstreamPort: upstream.port,
  });
  await portal.close();
  assert.deepEqual(await buyerPortalStatus(environment), { running: false });
  assert.deepEqual(
    await readdir(join(environment.GYBLOS_HOME, 'buyer-gateway')),
    [],
  );
  const again = await startBuyerPortal({
    environment,
    port: 0,
    upstreamPort: upstream.port,
  });
  await again.close();
});

void test('startup waits for a refused upstream, then fails with a code', async (t) => {
  const environment = await home(t);
  const started = performance.now();
  assert.equal(
    await startupCode(
      startBuyerPortal({
        environment,
        port: 0,
        upstreamPort: await unusedPort(),
        timing: { refusedHoldMs: 700, refusedRetryMs: 100 },
      }),
    ),
    PORTAL_STARTUP_CODES.UPSTREAM_ABSENT,
  );
  assert.ok(performance.now() - started >= 500);
  assert.deepEqual(
    await readdir(join(environment.GYBLOS_HOME, 'buyer-gateway')),
    [],
  );
});

void test('startup serves a buyer that starts listening during the hold', async (t) => {
  const environment = await home(t);
  const port = await unusedPort();
  const starting = startBuyerPortal({
    environment,
    port: 0,
    upstreamPort: port,
    timing: { refusedHoldMs: 10_000, refusedRetryMs: 100 },
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const upstream = await syntheticBuyer({ port });
  defer(t, () => upstream.close());
  const portal = await starting;
  defer(t, () => portal.close());
  assert.equal(portal.upstreamPort, port);
  assert.ok(upstream.received.length >= 1);
  assert.equal(upstream.forwarded().length, 0);
});

void test('startup refuses an upstream that does not demand a key', async (t) => {
  const environment = await home(t);
  const upstream = await syntheticBuyer({ mode: UPSTREAM_MODES.FREE });
  defer(t, () => upstream.close());
  assert.equal(
    await startupCode(
      startBuyerPortal({ environment, port: 0, upstreamPort: upstream.port }),
    ),
    PORTAL_STARTUP_CODES.UPSTREAM_UNVERIFIED,
  );
  const other = createServer((_request, response) =>
    response.writeHead(401, { 'www-authenticate': 'Bearer' }).end('not json'),
  );
  await new Promise<void>((resolve) =>
    other.listen(0, '127.0.0.1', () => resolve()),
  );
  defer(t, () => other.close());
  assert.equal(
    await startupCode(
      startBuyerPortal({
        environment,
        port: 0,
        upstreamPort: (other.address() as AddressInfo).port,
      }),
    ),
    PORTAL_STARTUP_CODES.UPSTREAM_UNVERIFIED,
  );
});

void test('a second portal on the same home and a used port are refused with codes', async (t) => {
  const environment = await home(t);
  const upstream = await syntheticBuyer();
  defer(t, () => upstream.close());
  const portal = await startBuyerPortal({
    environment,
    port: 0,
    upstreamPort: upstream.port,
  });
  defer(t, () => portal.close());
  assert.equal(
    await startupCode(
      startBuyerPortal({ environment, port: 0, upstreamPort: upstream.port }),
    ),
    PORTAL_STARTUP_CODES.RUNNING,
  );
  const otherHome = await home(t);
  assert.equal(
    await startupCode(
      startBuyerPortal({
        environment: otherHome,
        port: portal.port,
        upstreamPort: upstream.port,
      }),
    ),
    PORTAL_STARTUP_CODES.PORT_IN_USE,
  );
  assert.deepEqual(await buyerPortalStatus(otherHome), { running: false });
});

void test('invalid ports are refused before anything is created', async (t) => {
  const environment = await home(t);
  for (const options of [
    { port: -1 },
    { port: 70_000 },
    { upstreamPort: 0 },
    { port: 1.5 },
    { timing: { backstopMs: -1 } },
  ])
    assert.equal(
      await startupCode(startBuyerPortal({ environment, ...options })),
      PORTAL_STARTUP_CODES.OPTIONS,
    );
  await assert.rejects(readdir(join(environment.GYBLOS_HOME, 'buyer-gateway')));
});

void test('an idle portal closes at once and stops listening', async (t) => {
  const environment = await home(t);
  const upstream = await syntheticBuyer();
  defer(t, () => upstream.close());
  const portal = await startBuyerPortal({
    environment,
    port: 0,
    upstreamPort: upstream.port,
    timing: { backstopMs: 5_000 },
  });
  const health = await fetch(`${portal.url}/healthz`);
  await health.arrayBuffer();
  const started = performance.now();
  await portal.close();
  assert.ok(performance.now() - started < 5_000);
  await assert.rejects(fetch(`${portal.url}/healthz`));
});

void test('the portal refuses ambiguous authority and forwards only the delegated data plane', async (t) => {
  const environment = await home(t);
  const upstream = await syntheticBuyer();
  defer(t, () => upstream.close());
  const portal = await startBuyerPortal({
    environment,
    upstreamPort: upstream.port,
    port: 0,
  });
  defer(t, () => portal.close());
  const key = 'gyb_' + 'A'.repeat(43);
  for (const [path, headers, status] of [
    ['/healthz', { origin: 'null' }, 403],
    ['/healthz?x=1', { origin: 'null' }, 403],
    ['/v1/models', {}, 401],
    ['/v1/models', { authorization: 'Bearer ' + key.slice(0, 43) }, 401],
    ['/v1/models', { authorization: 'Bearer ' + key, 'x-api-key': key }, 401],
    ['/v1/gyblos/api-keys', { 'x-api-key': key }, 404],
  ] as const) {
    const response = await fetch(portal.url + path, { headers });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('connection'), 'close');
    await response.arrayBuffer();
  }
  assert.equal(upstream.received.length, 1);
  upstream.setHandler((_request, response, bytes) => {
    response
      .writeHead(201, {
        'content-type': 'text/event-stream',
        'x-private': 'private',
      })
      .end(bytes);
  });
  const body = Buffer.from([0, 10, 255, 13]);
  const response = await fetch(portal.url + '/v1/messages?discard=true', {
    method: 'POST',
    headers: {
      'x-api-key': key,
      'content-type': 'application/json',
      'x-gyblos-private': 'private',
    },
    body,
  });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('x-private'), null);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), body);
  assert.equal(upstream.received.length, 3);
  const [forwarded] = upstream.forwarded();
  assert.equal(forwarded?.url, '/v1/messages');
  assert.deepEqual(forwarded?.body, body);
  assert.equal(forwarded?.headers.host, '127.0.0.1:' + upstream.port);
  assert.equal(forwarded?.headers.authorization, 'Bearer ' + key);
  assert.equal(forwarded?.headers['x-api-key'], undefined);
  assert.equal(forwarded?.headers['x-gyblos-private'], undefined);
  upstream.setMode(UPSTREAM_MODES.FREE);
  const unavailable = await fetch(portal.url + '/v1/models', {
    headers: { 'x-api-key': key },
  });
  assert.equal(unavailable.status, 503);
  assert.equal(upstream.forwarded().length, 1);
  const health = await fetch(portal.url + '/healthz');
  assert.equal(health.status, 503);
});

void test('Responses errors after dispatch cannot trigger an automatic retry', async (t) => {
  const environment = await home(t);
  const upstream = await syntheticBuyer();
  defer(t, () => upstream.close());
  const portal = await startBuyerPortal({
    environment,
    port: 0,
    upstreamPort: upstream.port,
    timing: { backstopMs: 200 },
  });
  defer(t, () => portal.close());
  for (const timeout of [false, true]) {
    upstream.setHandler((request) => {
      if (!timeout) request.socket.destroy();
    });
    const response = await fetch(portal.url + '/v1/responses', {
      method: 'POST',
      headers: { 'x-api-key': 'gyb_' + 'A'.repeat(43) },
      body: '{}',
    });
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('x-should-retry'), 'false');
    assert.match(
      await response.text(),
      timeout ? /PORTAL_UPSTREAM_TIMEOUT/ : /PORTAL_UPSTREAM_FAILED/,
    );
  }
  assert.equal(upstream.forwarded().length, 2);
});

void test('disconnecting a stream leaves the buyer running and shutdown waits for its end', async (t) => {
  const environment = await home(t);
  const upstream = await syntheticBuyer();
  defer(t, () => upstream.close());
  const portal = await startBuyerPortal({
    environment,
    port: 0,
    upstreamPort: upstream.port,
  });
  defer(t, () => portal.close());
  let finish: () => void = () => assert.fail('the stream has not started');
  upstream.setHandler((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('data: first\n\n');
    finish = () => {
      assert.equal(response.destroyed, false);
      response.end('data: last\n\n');
    };
  });
  const controller = new AbortController();
  const stream = await fetch(portal.url + '/v1/messages', {
    signal: controller.signal,
    method: 'POST',
    headers: { 'x-api-key': 'gyb_' + 'A'.repeat(43) },
    body: '{}',
  });
  await stream.body?.getReader().read();
  controller.abort();
  let stopped = false;
  const closing = portal.close().then(() => {
    stopped = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(stopped, false);
  finish();
  await closing;
});
