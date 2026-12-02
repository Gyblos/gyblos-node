import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { FREE_EXECUTION } from '@gyblos/protocol/constants';
import { readDiagnostics } from '@gyblos/runtime/diagnostics';

import { gatewayProcess } from './support/buyer-gateway-process';
import {
  syntheticBuyer,
  UPSTREAM_MODES,
} from './support/buyer-gateway-upstream';

const secret = 'synthetic-private-canary';
const key = 'gyb_' + 'S'.repeat(43);
const post = (token = key, body = secret) => ({
  method: 'POST',
  headers: {
    authorization: 'Bearer ' + token,
    'content-type': 'application/json',
    'x-forwarded-for': '192.0.2.4',
  },
  body,
});

void test(
  'CLI gateway exposes only delegated data and keeps private bytes out of both diagnostic outputs',
  { timeout: 30_000 },
  async (t) => {
    const buyer = await syntheticBuyer();
    t.after(() => buyer.close());
    const edge = await gatewayProcess(t, buyer.port);
    const url = edge.url();
    buyer.setHandler((_req, res, body) => {
      res
        .writeHead(200, {
          'content-type': 'application/json',
          'x-private': secret,
        })
        .end(body);
    });
    for (const [path, method, status] of [
      ['/v1/gyblos/api-keys', 'POST', 404],
      ['/v1/messages', 'DELETE', 404],
      ['/v1/models', 'GET', 401],
    ] as const) {
      const result = await fetch(url + path, { method });
      assert.equal(result.status, status);
      await result.arrayBuffer();
    }
    const invalid = await fetch(url + '/v1/messages', post(key.slice(0, 43)));
    assert.equal(invalid.status, 401);
    await invalid.arrayBuffer();
    const ambiguous = await fetch(url + '/v1/responses', {
      ...post(),
      headers: { ...post().headers, 'x-api-key': key },
    });
    assert.equal(ambiguous.status, 401);
    await ambiguous.arrayBuffer();
    assert.equal(buyer.received.length, 1);
    const good = await new Promise<{ body: string; privateHeader: unknown }>(
      (resolve, reject) => {
        const outgoing = request(
          url + '/v1/messages?' + secret,
          {
            method: 'POST',
            headers: {
              'x-api-key': key,
              'content-type': 'application/json',
              connection: 'keep-alive, x-fixture-option',
              'x-fixture-option': 'fixture',
              cookie: secret,
              'x-gyblos-payment-observation': secret,
              'x-forwarded-for': '192.0.2.4',
            },
          },
          (incoming) => {
            const chunks: Buffer[] = [];
            incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
            incoming.on('error', reject);
            incoming.on('end', () =>
              resolve({
                body: Buffer.concat(chunks).toString(),
                privateHeader: incoming.headers['x-private'],
              }),
            );
          },
        );
        outgoing.on('error', reject).end(secret);
      },
    );
    assert.equal(good.body, secret);
    assert.equal(good.privateHeader, undefined);
    const sent = buyer.forwarded();
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.url, '/v1/messages');
    assert.deepEqual(Object.keys(sent[0]?.headers ?? {}).sort(), [
      'authorization',
      'connection',
      'content-length',
      'content-type',
      'host',
    ]);
    assert.equal(sent[0]?.headers.connection, 'close');
    assert.equal(sent[0]?.headers.authorization, 'Bearer ' + key);
    assert.equal(sent[0]?.headers.host, '127.0.0.1:' + buyer.port);
    const large = await fetch(
      url + '/v1/messages',
      post(key, 'x'.repeat(FREE_EXECUTION.requestBytes + 1)),
    );
    assert.equal(large.status, 413);
    await large.arrayBuffer();
    assert.equal(buyer.forwarded().length, 1);
    edge.stop();
    assert.equal((await edge.exited)[0], 0);
    assert.equal(buyer.started, 1);
    const records = await readDiagnostics(
      join(edge.directory, 'buyer-gateway', 'diagnostics'),
    );
    const forwarded = records.find((r) => r.code === 'GATEWAY_FORWARDED');
    assert.equal(
      forwarded?.keyDigestPrefix,
      createHash('sha256').update(key).digest('hex').slice(0, 12),
    );
    assert.equal(forwarded?.statusClass, 2);
    assert.equal((forwarded?.durationMs ?? -1) % 1000, 0);
    assert.ok(
      records
        .filter((r) => r.code === 'GATEWAY_UNAUTHORIZED')
        .every((r) => r.keyDigestPrefix === undefined),
    );
    const output = edge.stderr() + JSON.stringify(records);
    for (const canary of [secret, key, '192.0.2.4'])
      assert.equal(output.includes(canary), false);
  },
);

void test(
  'CLI gateway streams the first chunk before completion and drains disconnected clients at shutdown',
  { timeout: 30_000 },
  async (t) => {
    const buyer = await syntheticBuyer();
    t.after(() => buyer.close());
    const edge = await gatewayProcess(t, buyer.port);
    const finish: (() => void)[] = [];
    buyer.setHandler((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
      finish.push(() => {
        assert.equal(res.destroyed, false);
        res.end('data: last\n\n');
      });
    });
    const url = edge.url() + '/v1/responses';
    const controller = new AbortController();
    const a = await fetch(url, { ...post(), signal: controller.signal });
    const reader = a.body?.getReader();
    assert.ok(reader);
    assert.equal(
      Buffer.from((await reader.read()).value ?? []).toString(),
      'data: first\n\n',
    );
    controller.abort();
    const b = await fetch(url, post());
    const perKey = await fetch(url, post());
    assert.equal(perKey.status, 429);
    assert.match(await perKey.text(), /GATEWAY_CONCURRENCY_LIMITED/);
    const c = await fetch(url, post('gyb_' + 'T'.repeat(43)));
    const busy = await fetch(url, post('gyb_' + 'U'.repeat(43)));
    assert.equal(busy.status, 429);
    assert.match(await busy.text(), /GATEWAY_BUSY/);
    edge.stop();
    await delay(50);
    assert.equal(edge.running(), true);
    const [abandoned, ...active] = finish;
    for (const end of active) end();
    for (const response of [b, c])
      assert.equal(await response.text(), 'data: first\n\ndata: last\n\n');
    assert.equal(edge.running(), true);
    assert.ok(abandoned);
    abandoned();
    assert.equal((await edge.exited)[0], 0);
    assert.equal(buyer.forwarded().length, 3);
  },
);

void test(
  'CLI gateway holds a refused connection and never replays after a dispatched reset',
  { timeout: 30_000 },
  async (t) => {
    const original = await syntheticBuyer();
    const edge = await gatewayProcess(t, original.port);
    await original.close();
    const url = edge.url() + '/v1/responses';
    const held = fetch(url, post());
    await edge.refused;
    const replacement = await syntheticBuyer({ port: original.port });
    t.after(() => replacement.close());
    const result = await held;
    assert.equal(result.status, 200);
    await result.arrayBuffer();
    replacement.setHandler((req) => {
      req.socket.destroy();
    });
    const reset = await fetch(url, post());
    assert.equal(reset.status, 400);
    assert.equal(reset.headers.get('x-should-retry'), 'false');
    assert.match(await reset.text(), /GATEWAY_UPSTREAM_FAILED/);
    assert.equal(replacement.forwarded().length, 2);
    replacement.setMode(UPSTREAM_MODES.FREE);
    const refused = await fetch(url, post());
    assert.equal(refused.status, 503);
    assert.equal(replacement.forwarded().length, 2);
    edge.stop();
    assert.equal((await edge.exited)[0], 0);
    assert.equal(replacement.started, 2);
  },
);

void test(
  'CLI gateway exits before listening when the buyer accepts unauthenticated requests',
  { timeout: 30_000 },
  async (t) => {
    const buyer = await syntheticBuyer({ mode: UPSTREAM_MODES.FREE });
    t.after(() => buyer.close());
    const edge = await gatewayProcess(t, buyer.port);
    assert.deepEqual(edge.ready, {
      ok: false,
      code: 'GATEWAY_UPSTREAM_UNVERIFIED',
    });
    assert.equal((await edge.exited)[0], 1);
    assert.equal(buyer.forwarded().length, 0);
  },
);

void test(
  'a reset after response headers terminates the stream without a second dispatch',
  { timeout: 30_000 },
  async (t) => {
    const buyer = await syntheticBuyer();
    t.after(() => buyer.close());
    let reset: (() => void) | undefined;
    buyer.setHandler((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: partial\n\n');
      reset = () => req.socket.destroy();
    });
    const edge = await gatewayProcess(t, buyer.port);
    const result = await fetch(edge.url() + '/v1/chat/completions', post());
    assert.equal(result.status, 200);
    const reader = result.body?.getReader();
    assert.ok(reader);
    assert.equal(
      Buffer.from((await reader.read()).value ?? []).toString(),
      'data: partial\n\n',
    );
    assert.ok(reset);
    reset();
    await assert.rejects(reader.read());
    assert.equal(buyer.forwarded().length, 1);
    edge.stop();
    assert.equal((await edge.exited)[0], 0);
    assert.equal(buyer.started, 1);
  },
);

void test(
  'the second supervisor stop cuts a pending upstream while the first drains',
  { timeout: 30_000 },
  async (t) => {
    const buyer = await syntheticBuyer();
    t.after(() => buyer.close());
    let ended = false;
    buyer.setHandler((request, res) => {
      request.socket.once('close', () => {
        ended = true;
      });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: started\n\n');
    });
    const edge = await gatewayProcess(t, buyer.port);
    const result = await fetch(edge.url() + '/v1/messages', post());
    const reader = result.body?.getReader();
    assert.ok(reader);
    await reader.read();
    edge.stop();
    await delay(50);
    assert.equal(edge.running(), true);
    assert.equal(ended, false);
    edge.stop();
    await assert.rejects(reader.read());
    assert.equal((await edge.exited)[0], 0);
    assert.equal(ended, true);
    assert.equal(buyer.forwarded().length, 1);
  },
);

void test('the fixture counts a credentialed start before body completion', async (t) => {
  const buyer = await syntheticBuyer();
  t.after(() => buyer.close());
  const outgoing = request({
    host: '127.0.0.1',
    port: buyer.port,
    method: 'POST',
    path: '/v1/messages',
    headers: { authorization: 'Bearer ' + key, 'content-length': 1 },
  });
  outgoing.on('error', () => {});
  t.after(() => outgoing.destroy());
  outgoing.flushHeaders();
  const deadline = performance.now() + 5000;
  while (!buyer.started) {
    assert.ok(performance.now() < deadline);
    await delay(5);
  }
  outgoing.destroy();
  assert.equal(buyer.started, 1);
  assert.equal(buyer.forwarded().length, 0);
});
