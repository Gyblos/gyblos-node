import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { GATEWAY_LIMITS } from '@gyblos/buyer/gateway-constants';
import { startBuyerGateway } from '@gyblos/buyer/gateway-startup';

import { gatewayLatch, syntheticBuyer } from './support/buyer-gateway-upstream';

void test('unverified keys share an address bucket and verified keys keep their own rate', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-limits-'));
  const upstream = await syntheticBuyer();
  const gateway = await startBuyerGateway({
    environment: { GYBLOS_HOME: directory },
    port: 0,
    upstreamPort: upstream.port,
  });
  t.after(async () => {
    gateway.force();
    await gateway.close();
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  });
  const key = 'gyb_' + 'A'.repeat(43);
  const call = async (token: string) => {
    const res = await fetch(gateway.url + '/v1/models', {
      headers: { 'x-api-key': token },
    });
    await res.arrayBuffer();
    return res.status;
  };
  assert.equal(await call(key), 200);
  upstream.setHandler((req, res) => {
    res
      .writeHead(req.headers.authorization === 'Bearer ' + key ? 200 : 401)
      .end();
  });
  const other = 'gyb_' + 'B'.repeat(43);
  for (let i = 0; i < 9; i++) assert.equal(await call(other), 401);
  assert.equal(await call(other), 429);
  assert.equal(await call(key), 200);
  assert.equal(upstream.forwarded().length, 11);
});

void test('two calls per key and three global calls hold their slots until completion', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-concurrency-'));
  const upstream = await syntheticBuyer();
  const gateway = await startBuyerGateway({
    environment: { GYBLOS_HOME: directory },
    port: 0,
    upstreamPort: upstream.port,
  });
  const pending: (() => void)[] = [];
  let notify: (() => void) | undefined;
  upstream.setHandler((_request, response) => {
    pending.push(() => response.end('ok'));
    notify?.();
  });
  t.after(async () => {
    for (const finish of pending) finish();
    gateway.force();
    await gateway.close();
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  });
  const call = (letter: string) =>
    fetch(gateway.url + '/v1/responses', {
      method: 'POST',
      headers: { 'x-api-key': 'gyb_' + letter.repeat(43) },
      body: '{}',
    });
  async function hold(letter: string) {
    const arrived = new Promise<void>((resolve) => {
      notify = resolve;
    });
    const result = call(letter);
    await arrived;
    return { result };
  }
  const a = await hold('A');
  const b = await hold('A');
  const limited = await call('A');
  assert.equal(limited.status, 429);
  assert.match(await limited.text(), /GATEWAY_CONCURRENCY_LIMITED/);
  const c = await hold('B');
  const busy = await call('C');
  assert.equal(busy.status, 429);
  assert.match(await busy.text(), /GATEWAY_BUSY/);
  assert.equal(upstream.forwarded().length, 3);
  for (const finish of pending) finish();
  for (const held of [a, b, c])
    assert.equal(await (await held.result).text(), 'ok');
});

async function limitedGateway(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-bounds-'));
  const upstream = await syntheticBuyer();
  const gateway = await startBuyerGateway({
    environment: { GYBLOS_HOME: directory },
    port: 0,
    upstreamPort: upstream.port,
  });
  t.after(async () => {
    gateway.force();
    await gateway.close();
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { upstream, gateway };
}

void test('idle address expiry removes an unused identity while the gateway is quiet', async (t) => {
  const original = GATEWAY_LIMITS.idleMs;
  Object.assign(GATEWAY_LIMITS, { idleMs: 30 });
  t.after(() => {
    Object.assign(GATEWAY_LIMITS, { idleMs: original });
  });
  const { gateway } = await limitedGateway(t);
  const address = '192.0.2.15';
  const deleted: number[] = [];
  const remove = Map.prototype.delete;
  t.mock.method(
    Map.prototype,
    'delete',
    function (this: Map<unknown, unknown>, id: unknown) {
      if (id === address) deleted.push(1);
      return remove.call(this, id);
    },
  );
  const result = await fetch(gateway.url + '/healthz', {
    headers: { 'x-forwarded-for': address },
  });
  await result.text();
  deleted.length = 0;
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.ok(deleted.length);
});

void test('a valid key accounts for route and Origin refusals without replacing their codes', async (t) => {
  const { gateway } = await limitedGateway(t);
  const burst = GATEWAY_LIMITS.key.burst;
  Object.assign(GATEWAY_LIMITS.key, { burst: 0 });
  t.after(() => {
    Object.assign(GATEWAY_LIMITS.key, { burst });
  });
  const headers = { 'x-api-key': 'gyb_' + 'R'.repeat(43) };
  assert.equal(
    (await fetch(gateway.url + '/v1/models', { headers })).status,
    200,
  );
  assert.equal(
    (await fetch(gateway.url + '/unknown', { headers })).status,
    404,
  );
  assert.equal(
    (
      await fetch(gateway.url + '/v1/models', {
        headers: { ...headers, origin: 'null' },
      })
    ).status,
    403,
  );
});

void test('the body budget stays reserved through forwarding and releases after completion', async (t) => {
  const previous = GATEWAY_LIMITS.bodyBytes;
  Object.assign(GATEWAY_LIMITS, { bodyBytes: 8 });
  t.after(() => {
    Object.assign(GATEWAY_LIMITS, { bodyBytes: previous });
  });
  const { gateway, upstream } = await limitedGateway(t);
  const arrival = gatewayLatch<void>();
  const release = gatewayLatch<void>();
  upstream.setHandler(async (_req, res) => {
    arrival.resolve();
    await release.promise;
    res.end('ok');
  });
  const send = () =>
    fetch(gateway.url + '/v1/messages/count_tokens', {
      method: 'POST',
      headers: { 'x-api-key': 'gyb_' + 'B'.repeat(43) },
      body: '12345678',
    });
  const first = send();
  await arrival.promise;
  const second = send();
  const timeout = setTimeout(release.resolve, 300);
  try {
    assert.equal((await second).status, 429);
  } finally {
    clearTimeout(timeout);
    release.resolve();
    await (await first).text();
  }
  assert.equal((await send()).status, 200);
});

void test('fragmented input is forwarded once with its exact bytes', async (t) => {
  const { gateway, upstream } = await limitedGateway(t);
  await new Promise<void>((resolve, reject) => {
    const outgoing = request(
      gateway.url + '/v1/messages/count_tokens',
      { method: 'POST', headers: { 'x-api-key': 'gyb_' + 'F'.repeat(43) } },
      (incoming) => {
        incoming.on('error', reject);
        incoming.on('end', resolve);
        incoming.resume();
      },
    );
    outgoing.on('error', reject);
    outgoing.write('first', () => outgoing.end(' last'));
  });
  assert.deepEqual(
    upstream.forwarded().map((item) => item.body.toString()),
    ['first last'],
  );
});

void test('idle expiry respects lockouts and capacity evicts the least recently used identity', async (t) => {
  const interval = globalThis.setInterval;
  let sweep: NodeJS.Timeout | undefined;
  t.mock.method(
    globalThis,
    'setInterval',
    (callback: () => void, ms: number) => {
      const timer = interval(callback, ms);
      if (ms === 15) sweep = timer;
      return timer;
    },
  );
  let identities: Map<unknown, unknown> | undefined;
  const set = Map.prototype.set;
  t.mock.method(
    Map.prototype,
    'set',
    function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
      if (
        key === '192.0.2.1' &&
        typeof value === 'object' &&
        value &&
        'expires' in value
      )
        identities = this;
      return set.call(this, key, value);
    },
  );
  const saved = { ...GATEWAY_LIMITS };
  Object.assign(GATEWAY_LIMITS, {
    addressEntries: 2,
    idleMs: 15,
    failures: 1,
    lockMs: 3000,
  });
  t.after(() => {
    Object.assign(GATEWAY_LIMITS, saved);
  });
  const { gateway, upstream } = await limitedGateway(t);
  upstream.setHandler((_req, res) => {
    res.writeHead(401).end();
  });
  const send = async (address: string) => {
    const res = await fetch(gateway.url + '/v1/models', {
      headers: {
        'x-api-key': 'gyb_' + 'F'.repeat(43),
        'x-forwarded-for': address,
      },
    });
    await res.text();
    return res.status;
  };
  assert.equal(await send('192.0.2.1'), 401);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(sweep);
  clearInterval(sweep);
  assert.equal(await send('192.0.2.1'), 429);
  assert.equal(await send('192.0.2.2'), 401);
  let scans = 0;
  const iterate = Map.prototype[Symbol.iterator];
  assert.ok(identities);
  const inspected = t.mock.method(
    identities,
    Symbol.iterator,
    function (this: Map<unknown, unknown>) {
      scans++;
      return iterate.call(this);
    },
  );
  try {
    assert.equal(await send('192.0.2.3'), 401);
    assert.equal(scans, 0);
  } finally {
    inspected.mock.restore();
  }
  assert.equal(await send('192.0.2.2'), 429);
  assert.equal(upstream.forwarded().length, 3);
});
