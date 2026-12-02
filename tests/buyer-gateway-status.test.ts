import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs, { mkdtemp, rm, unlink } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startBuyerGateway } from '@gyblos/buyer/gateway-startup';
import { buyerGatewayStatus } from '@gyblos/buyer/gateway-status';
import { buyerGatewayLayout } from '@gyblos/config/home-gateway';
import {
  ensurePrivateDirectory,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import {
  gatewayLatch,
  syntheticBuyer,
  unusedPort,
} from './support/buyer-gateway-upstream';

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

void test('a saved snapshot with a reused live PID cannot prove gateway activity', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-stale-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: directory };
  const layout = buyerGatewayLayout(environment);
  await ensurePrivateDirectory(layout.root);
  const port = await unusedPort();
  await writePrivateFile(
    layout.state,
    JSON.stringify({
      version: 1,
      pid: process.pid,
      ready: true,
      draining: false,
      inFlight: 0,
      port,
      upstreamPort: port,
    }),
    4096,
  );
  const result = await buyerGatewayStatus(environment);
  assert.equal(result.running, null);
  assert.ok(!('inFlight' in result));
});

void test('activity stays unknown when a gateway instance has stopped updating its state', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-unknown-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: directory };
  const layout = buyerGatewayLayout(environment);
  await ensurePrivateDirectory(layout.root);
  const port = await unusedPort();
  await writePrivateFile(
    layout.state,
    JSON.stringify({
      version: 1,
      instance: 'a9849a90-83d6-4506-80d6-f998aa0998ee',
      sequence: 1,
      writtenAt: 0,
      pid: process.pid,
      ready: true,
      draining: false,
      inFlight: 0,
      port,
      upstreamPort: port,
    }),
    4096,
  );
  const result = await buyerGatewayStatus(environment);
  assert.deepEqual(result, { running: null });
});

void test('missing state during an active dispatch leaves activity unknown', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-missing-'));
  const environment = { GYBLOS_HOME: directory };
  const upstream = await syntheticBuyer();
  const gateway = await startBuyerGateway({
    environment,
    port: 0,
    upstreamPort: upstream.port,
  });
  const arrived = gatewayLatch<void>();
  const finish = gatewayLatch<void>();
  upstream.setHandler(async (_req, res) => {
    arrived.resolve();
    await finish.promise;
    res.end('done');
  });
  const call = fetch(gateway.url + '/v1/models', {
    headers: { 'x-api-key': 'gyb_' + 'M'.repeat(43) },
  });
  const state = buyerGatewayLayout(environment).state;
  try {
    await arrived.promise;
    const saved = await fs.readFile(state, 'utf8');
    await unlink(state);
    try {
      assert.deepEqual(await buyerGatewayStatus(environment), {
        running: null,
      });
    } finally {
      await writePrivateFile(state, saved, 4096);
    }
  } finally {
    finish.resolve();
    await (await call).text();
    await gateway.close();
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  }
});

void test('legacy state cannot identify a service on a reused port', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-legacy-'));
  const environment = { GYBLOS_HOME: directory };
  const upstream = await syntheticBuyer({ mode: 'free' });
  t.after(async () => {
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  });
  const layout = buyerGatewayLayout(environment);
  await ensurePrivateDirectory(layout.root);
  await writePrivateFile(
    layout.state,
    JSON.stringify({
      version: 1,
      port: upstream.port,
      upstreamPort: upstream.port,
    }),
    4096,
  );
  assert.deepEqual(await buyerGatewayStatus(environment), { running: null });
  assert.equal(upstream.received.length, 0);
});

void test('status retries a snapshot replaced during the initial private-file check', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-replace-'));
  const environment = { GYBLOS_HOME: directory };
  const upstream = await syntheticBuyer();
  const gateway = await startBuyerGateway({
    environment,
    port: 0,
    upstreamPort: upstream.port,
  });
  t.after(async () => {
    await gateway.close();
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  });
  const state = buyerGatewayLayout(environment).state;
  const saved = await fs.readFile(state, 'utf8');
  const lstat = fs.lstat;
  let replaced = false;
  const mock = t.mock.method(
    fs,
    'lstat',
    async (...args: Parameters<typeof lstat>) => {
      if (!replaced && args[0] === state) {
        replaced = true;
        await writePrivateFile(state, saved, 4096);
      }
      return Reflect.apply(lstat, fs, args);
    },
  );
  syncBuiltinESMExports();
  try {
    assert.equal((await buyerGatewayStatus(environment)).running, true);
    assert.ok(replaced);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

void test('instance initialization failure leaves the gateway home available for another start', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-instance-'));
  const environment = { GYBLOS_HOME: directory };
  const upstream = await syntheticBuyer();
  t.after(async () => {
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  });
  const options = { environment, port: 0, upstreamPort: upstream.port };
  const fault = t.mock.method(crypto, 'randomUUID', () => {
    throw new Error('synthetic initialization failure');
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(startBuyerGateway(options));
  } finally {
    fault.mock.restore();
    syncBuiltinESMExports();
  }
  const gateway = await startBuyerGateway(options);
  await gateway.close();
});

void test('a persistently unsafe snapshot still returns the state error after bounded retries', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-unsafe-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: directory };
  const layout = buyerGatewayLayout(environment);
  await ensurePrivateDirectory(layout.root);
  await fs.mkdir(layout.state);
  await assert.rejects(
    buyerGatewayStatus(environment),
    /GATEWAY_STATE_UNAVAILABLE/,
  );
});
