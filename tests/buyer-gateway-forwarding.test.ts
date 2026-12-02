import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startBuyerGateway } from '@gyblos/buyer/gateway-startup';
import { FREE_EXECUTION } from '@gyblos/protocol/constants';

import {
  syntheticBuyer,
  UPSTREAM_MODES,
} from './support/buyer-gateway-upstream';

async function fixture(t: test.TestContext, verifyMs = 30_000) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-gateway-forward-'));
  const upstream = await syntheticBuyer();
  const gateway = await startBuyerGateway({
    environment: { GYBLOS_HOME: directory },
    port: 0,
    upstreamPort: upstream.port,
    timing: { verifyMs },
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
