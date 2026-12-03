import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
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

import { syntheticBuyer, unusedPort } from './support/buyer-gateway-upstream';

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
  'a proven key keeps evidence when a later request is refused',
  { timeout: 20_000 },
  async (t) => {
    const directory = await mkdtemp(
      join(tmpdir(), 'gateway-key-evidence-401-'),
    );
    const upstream = await syntheticBuyer();
    const gateway = await startBuyerGateway({
      environment: { GYBLOS_HOME: directory },
      port: 0,
      upstreamPort: upstream.port,
    });
    const provenKey = 'gyb_' + 'E'.repeat(43);
    const provenPrefix = crypto
      .createHash('sha256')
      .update(provenKey)
      .digest('hex')
      .slice(0, 12);
    let refuse = false;
    upstream.setHandler((request, response) => {
      const status =
        request.headers.authorization === `Bearer ${provenKey}` && !refuse
          ? 200
          : 401;
      response
        .writeHead(status, { 'content-type': 'application/json' })
        .end(JSON.stringify({ object: 'list', data: [] }));
    });
    t.after(async () => {
      await gateway.close();
      await upstream.close();
      await rm(directory, { recursive: true, force: true });
    });
    const headers = { 'x-api-key': provenKey };
    const first = await fetch(`http://127.0.0.1:${gateway.port}/v1/models`, {
      headers,
    });
    await first.arrayBuffer();
    assert.equal(first.status, 200);
    refuse = true;
    const second = await fetch(`http://127.0.0.1:${gateway.port}/v1/models`, {
      headers,
    });
    await second.arrayBuffer();
    assert.equal(second.status, 401);
    const random = await fetch(`http://127.0.0.1:${gateway.port}/v1/models`, {
      headers: { 'x-api-key': 'gyb_' + '0'.repeat(43) },
    });
    await random.arrayBuffer();
    assert.equal(random.status, 401);
    const deadline = performance.now() + 5_000;
    for (;;) {
      const status = await buyerGatewayStatus({
        environment: { GYBLOS_HOME: directory },
      });
      const row =
        status.running === true ? status.keys?.[provenPrefix] : undefined;
      if (row) {
        assert.equal(Object.keys(status.keys ?? {}).length, 1);
        assert.equal(row.accepted, 1);
        assert.equal(row.buyerRefusals, 1);
        break;
      }
      assert.ok(performance.now() < deadline, 'proven key evidence missing');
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
