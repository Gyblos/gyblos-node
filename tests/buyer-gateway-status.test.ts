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

type RunningGatewayStatus = Extract<
  Awaited<ReturnType<typeof buyerGatewayStatus>>,
  { running: true }
>;
type KeyEvidenceRow = NonNullable<RunningGatewayStatus['keys']>[string];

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

void test(
  'gateway status reports bounded content-free counters for one key digest prefix',
  { timeout: 15_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'gateway-key-evidence-'));
    const environment = { GYBLOS_HOME: directory };
    const upstream = await syntheticBuyer();
    const gateway = await startBuyerGateway({
      environment,
      port: 0,
      upstreamPort: upstream.port,
    });
    const key = 'gyb_' + 'E'.repeat(43);
    const prefix = crypto
      .createHash('sha256')
      .update(key)
      .digest('hex')
      .slice(0, 12);
    const finish: (() => void)[] = [];
    upstream.setHandler((request, response) => {
      if (request.url === '/v1/responses') {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('data: open\n\n');
        finish.push(() => response.end('data: done\n\n'));
        return;
      }
      if (request.url === '/v1/messages') {
        response
          .writeHead(403, { 'content-type': 'application/json' })
          .end(JSON.stringify({ error: { gyblos_code: 'BUYER_KEY_REVOKED' } }));
        return;
      }
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ object: 'list', data: [] }));
    });
    t.after(async () => {
      for (const end of finish.splice(0)) end();
      await gateway.close();
      await upstream.close();
      await rm(directory, { recursive: true, force: true });
    });
    const headers = {
      'x-api-key': key,
      'content-type': 'application/json',
    };
    assert.equal(
      (await fetch(gateway.url + '/v1/models', { headers })).status,
      200,
    );
    const streaming = await Promise.all([
      fetch(gateway.url + '/v1/responses', {
        method: 'POST',
        headers,
        body: '{}',
      }),
      fetch(gateway.url + '/v1/responses', {
        method: 'POST',
        headers,
        body: '{}',
      }),
    ]);
    assert.deepEqual(
      streaming.map((response) => response.status),
      [200, 200],
    );
    const limited = await fetch(gateway.url + '/v1/responses', {
      method: 'POST',
      headers,
      body: '{}',
    });
    assert.equal(limited.status, 429);
    await limited.text();
    for (const end of finish.splice(0)) end();
    for (const response of streaming) await response.text();
    assert.equal(
      (
        await fetch(gateway.url + '/v1/messages', {
          method: 'POST',
          headers,
          body: '{}',
        })
      ).status,
      403,
    );
    assert.equal(
      (await fetch(gateway.url + '/unknown', { headers })).status,
      404,
    );
    for (let index = 0; index < 31; index++)
      await fetch(gateway.url + '/v1/models', { headers }).then((response) =>
        response.arrayBuffer(),
      );

    const deadline = performance.now() + 5_000;
    let row: KeyEvidenceRow | undefined;
    for (;;) {
      const status = await buyerGatewayStatus(environment);
      row = status.running === true ? status.keys?.[prefix] : undefined;
      if ((row?.rateRefusals ?? 0) > 0) break;
      assert.ok(performance.now() < deadline, 'missing key evidence');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(row);
    assert.equal(row.accepted + row.rateRefusals, 34);
    assert.equal(row.buyerRefusals, 1);
    assert.equal(row.gatewayRefusals, row.rateRefusals + 2);
    assert.ok(row.rateRefusals > 0);
    assert.equal(row.concurrencyRefusals, 1);
    assert.equal(row.peakInFlight, 2);
    assert.ok(Number.isSafeInteger(row.firstSeen));
    assert.ok(Number.isSafeInteger(row.lastSeen));
    assert.ok(row.firstSeen <= row.lastSeen);
    const state = JSON.stringify(row);
    assert.equal(state.includes(key), false);
    assert.equal(
      state.includes(crypto.createHash('sha256').update(key).digest('hex')),
      false,
    );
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

void test(
  'unproven random keys cannot evict evidence for a proven key',
  { timeout: 20_000 },
  async (t) => {
    const directory = await mkdtemp(
      join(tmpdir(), 'gateway-key-evidence-flood-'),
    );
    const environment = { GYBLOS_HOME: directory };
    const upstream = await syntheticBuyer();
    const gateway = await startBuyerGateway({
      environment,
      port: 0,
      upstreamPort: upstream.port,
    });
    const provenKey = 'gyb_' + 'F'.repeat(43);
    const provenPrefix = crypto
      .createHash('sha256')
      .update(provenKey)
      .digest('hex')
      .slice(0, 12);
    upstream.setHandler((request, response) => {
      const status =
        request.headers.authorization === `Bearer ${provenKey}` ? 200 : 401;
      response
        .writeHead(status, { 'content-type': 'application/json' })
        .end(JSON.stringify({ object: 'list', data: [] }));
    });
    t.after(async () => {
      await gateway.close();
      await upstream.close();
      await rm(directory, { recursive: true, force: true });
    });
    const provenHeaders = {
      'x-api-key': provenKey,
      'x-forwarded-for': '198.51.100.1',
    };
    assert.equal(
      (await fetch(gateway.url + '/v1/models', { headers: provenHeaders }))
        .status,
      200,
    );
    for (let index = 0; index < 70; index++) {
      const noiseKey = 'gyb_' + String(index).padStart(43, '0');
      const response = await fetch(gateway.url + '/v1/models', {
        headers: {
          'x-api-key': noiseKey,
          'x-forwarded-for': `198.51.100.${index + 2}`,
        },
      });
      assert.equal(response.status, 401);
      await response.arrayBuffer();
    }
    assert.equal(
      (await fetch(gateway.url + '/v1/models', { headers: provenHeaders }))
        .status,
      200,
    );
    const deadline = performance.now() + 5_000;
    for (;;) {
      const status = await buyerGatewayStatus(environment);
      const row =
        status.running === true ? status.keys?.[provenPrefix] : undefined;
      if (row) {
        assert.equal(row.accepted, 2);
        assert.equal(row.buyerRefusals, 0);
        break;
      }
      assert.ok(
        performance.now() < deadline,
        'proven key evidence was evicted or missing',
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  },
);

void test(
  'upstream server failures are not counted as buyer refusals',
  { timeout: 15_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'gateway-key-upstream-'));
    const environment = { GYBLOS_HOME: directory };
    const upstream = await syntheticBuyer();
    const gateway = await startBuyerGateway({
      environment,
      port: 0,
      upstreamPort: upstream.port,
    });
    const key = 'gyb_' + '5'.repeat(43);
    const prefix = crypto
      .createHash('sha256')
      .update(key)
      .digest('hex')
      .slice(0, 12);
    upstream.setHandler((_request, response) => {
      response
        .writeHead(503, { 'content-type': 'application/json' })
        .end(
          JSON.stringify({ error: { message: 'synthetic upstream failure' } }),
        );
    });
    t.after(async () => {
      await gateway.close();
      await upstream.close();
      await rm(directory, { recursive: true, force: true });
    });
    const response = await fetch(gateway.url + '/v1/models', {
      headers: { 'x-api-key': key },
    });
    assert.equal(response.status, 503);
    await response.arrayBuffer();
    const deadline = performance.now() + 5_000;
    for (;;) {
      const status = await buyerGatewayStatus(environment);
      const row = status.running === true ? status.keys?.[prefix] : undefined;
      if (row) {
        assert.equal(row.accepted, 0);
        assert.equal(row.buyerRefusals, 0);
        break;
      }
      assert.ok(
        performance.now() < deadline,
        'missing upstream failure evidence row',
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  },
);

void test('out-of-range key evidence timestamps make gateway state unavailable', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-key-time-'));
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
      writtenAt: Date.now(),
      pid: process.pid,
      ready: true,
      draining: false,
      inFlight: 0,
      port,
      upstreamPort: port,
      keys: {
        aaaa5555cccc: {
          accepted: 0,
          buyerRefusals: 0,
          gatewayRefusals: 0,
          rateRefusals: 0,
          concurrencyRefusals: 0,
          peakInFlight: 0,
          firstSeen: Number.MAX_SAFE_INTEGER,
          lastSeen: Number.MAX_SAFE_INTEGER,
        },
      },
    }),
    4096,
  );
  await assert.rejects(
    buyerGatewayStatus(environment),
    /GATEWAY_STATE_UNAVAILABLE/,
  );
});

void test(
  'peak key evidence includes admitted requests held in upstream connection setup',
  { timeout: 15_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'gateway-key-held-'));
    const environment = { GYBLOS_HOME: directory };
    const upstream = await syntheticBuyer();
    const gateway = await startBuyerGateway({
      environment,
      port: 0,
      upstreamPort: upstream.port,
      timing: {
        probeMs: 100,
        refusedHoldMs: 700,
        refusedRetryMs: 100,
      },
    });
    const key = 'gyb_' + 'H'.repeat(43);
    const prefix = crypto
      .createHash('sha256')
      .update(key)
      .digest('hex')
      .slice(0, 12);
    upstream.setHandler((_request, response) => {
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ object: 'list', data: [] }));
    });
    let closeUpstream = async () => {
      await upstream.close();
    };
    t.after(async () => {
      await gateway.close();
      await closeUpstream();
      await rm(directory, { recursive: true, force: true });
    });
    const headers = {
      'x-api-key': key,
      'content-type': 'application/json',
    };
    assert.equal(
      (await fetch(gateway.url + '/v1/models', { headers })).status,
      200,
    );
    await closeUpstream();
    closeUpstream = async () => {};
    const held = await Promise.all([
      fetch(gateway.url + '/v1/responses', {
        method: 'POST',
        headers,
        body: '{}',
      }),
      fetch(gateway.url + '/v1/responses', {
        method: 'POST',
        headers,
        body: '{}',
      }),
    ]);
    assert.deepEqual(
      held.map((response) => response.status),
      [503, 503],
    );
    for (const response of held) await response.arrayBuffer();
    const deadline = performance.now() + 5_000;
    for (;;) {
      const status = await buyerGatewayStatus(environment);
      const row = status.running === true ? status.keys?.[prefix] : undefined;
      if (row) {
        assert.equal(row.peakInFlight, 2);
        break;
      }
      assert.ok(performance.now() < deadline, 'missing held key evidence');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  },
);

void test(
  'terminal upstream failures count as gateway refusals for a proven key',
  { timeout: 15_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'gateway-key-relay-'));
    const environment = { GYBLOS_HOME: directory };
    const upstream = await syntheticBuyer();
    const gateway = await startBuyerGateway({
      environment,
      port: 0,
      upstreamPort: upstream.port,
      timing: { backstopMs: 200 },
    });
    const key = 'gyb_' + 'R'.repeat(43);
    const prefix = crypto
      .createHash('sha256')
      .update(key)
      .digest('hex')
      .slice(0, 12);
    upstream.setHandler((_request, response) => {
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ object: 'list', data: [] }));
    });
    t.after(async () => {
      await gateway.close();
      await upstream.close();
      await rm(directory, { recursive: true, force: true });
    });
    const headers = {
      'x-api-key': key,
      'content-type': 'application/json',
    };
    assert.equal(
      (await fetch(gateway.url + '/v1/models', { headers })).status,
      200,
    );
    upstream.setHandler((request) => {
      request.socket.destroy();
    });
    const reset = await fetch(gateway.url + '/v1/responses', {
      method: 'POST',
      headers,
      body: '{}',
    });
    assert.match(await reset.text(), /GATEWAY_UPSTREAM_FAILED/);
    upstream.setHandler(() => {});
    const timeout = await fetch(gateway.url + '/v1/responses', {
      method: 'POST',
      headers,
      body: '{}',
    });
    assert.match(await timeout.text(), /GATEWAY_UPSTREAM_TIMEOUT/);
    const deadline = performance.now() + 5_000;
    for (;;) {
      const status = await buyerGatewayStatus(environment);
      const row = status.running === true ? status.keys?.[prefix] : undefined;
      if (row) {
        assert.equal(row.gatewayRefusals, 2);
        break;
      }
      assert.ok(performance.now() < deadline, 'missing relay refusal evidence');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  },
);
