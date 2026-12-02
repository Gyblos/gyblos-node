import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startBuyerGateway } from '@gyblos/buyer/gateway-startup';
import { buyerGatewayStatus } from '@gyblos/buyer/gateway-status';

import { syntheticBuyer } from './support/buyer-gateway-upstream';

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

void test(
  'private status reports an in-flight dispatch even while the listener drains',
  { timeout: 15_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'gateway-status-'));
    const environment = { GYBLOS_HOME: directory };
    const upstream = await syntheticBuyer();
    const gateway = await startBuyerGateway({
      environment,
      port: 0,
      upstreamPort: upstream.port,
    });
    let finish: (() => void) | undefined;
    upstream.setHandler((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: hello\n\n');
      finish = () => res.end();
    });
    t.after(async () => {
      finish?.();
      await gateway.close();
      await upstream.close();
      await rm(directory, { recursive: true, force: true });
    });
    const response = await fetch(gateway.url + '/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': 'gyb_' + 'C'.repeat(43) },
      body: '{}',
    });
    const closing = gateway.close();
    const deadline = performance.now() + 4_000;
    for (;;) {
      const status = await buyerGatewayStatus(environment);
      if (
        status.running &&
        'draining' in status &&
        status.draining &&
        'inFlight' in status &&
        status.inFlight === 1
      )
        break;
      assert.ok(
        performance.now() < deadline,
        'status did not report the active drain',
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(finish);
    finish();
    await response.arrayBuffer();
    await closing;
    assert.deepEqual(await buyerGatewayStatus(environment), { running: false });
  },
);
