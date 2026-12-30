import assert from 'node:assert/strict';
import { once } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import net, { createServer, Server, type NetConnectOpts } from 'node:net';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { LOCALHOST } from '@gyblos/config';
import { SESSION_STOP } from '@gyblos/protocol/session-stop';
import { HTTP_OVER_IROH } from '@gyblos/transport-iroh/constants';

import { batchDeferred } from './support/batch-deferred';
import { batchLoopback } from './support/batch-loopback';
import { within } from './support/test-deadline';

const IDS = { buyerNodeId: 'a'.repeat(64), sellerNodeId: 'b'.repeat(64) };
const SETTLE_MS = 5_000;
const CONNECTED_MS = 100;

async function loopbackConnection() {
  const wire = await batchLoopback(
    { exchange: () => Promise.reject(new Error('unused')) },
    IDS,
  );
  const connection = await wire.endpoint.connect(wire.destination, []);
  return { wire, connection };
}

void test('a loopback stream still opening rejects when its connection closes', async (t) => {
  const { wire, connection } = await loopbackConnection();
  t.after(wire.close);
  const opening = connection.openBi();
  connection.close(HTTP_OVER_IROH.streamCloseCode, []);
  await assert.rejects(
    within(opening, SETTLE_MS),
    /^Error: Synthetic stream closed$/,
  );
});

void test('a closed loopback connection refuses new streams', async (t) => {
  const { wire, connection } = await loopbackConnection();
  t.after(wire.close);
  connection.close(HTTP_OVER_IROH.streamCloseCode, []);
  await assert.rejects(
    within(connection.openBi(), SETTLE_MS),
    /^Error: Synthetic connection closed$/,
  );
});

void test('a loopback stream rejects when its connection closes during the server handoff', async (t) => {
  const { wire, connection } = await loopbackConnection();
  const emit = Server.prototype.emit;
  const held: (() => void)[] = [];
  const seen = batchDeferred<void>();
  Server.prototype.emit = function (
    this: Server,
    event: string | symbol,
    ...args: unknown[]
  ) {
    if (event !== 'connection') return emit.call(this, event, ...args);
    held.push(() => emit.call(this, event, ...args));
    seen.resolve();
    return true;
  };
  t.after(async () => {
    Server.prototype.emit = emit;
    for (const release of held) release();
    await wire.close();
  });
  const opening = connection.openBi();
  await within(Promise.race([seen.promise, opening]), SETTLE_MS);
  await delay(CONNECTED_MS);
  connection.close(HTTP_OVER_IROH.streamCloseCode, []);
  await assert.rejects(
    within(opening, SETTLE_MS),
    /^Error: Synthetic stream closed$/,
  );
});

void test('a loopback connection cut before a read fails that read instead of ending the stream', async (t) => {
  const { wire, connection } = await loopbackConnection();
  t.after(wire.close);
  const { recv } = await connection.openBi();
  wire.reset();
  await delay(CONNECTED_MS);
  await assert.rejects(
    within(recv.read(1), SETTLE_MS),
    /^Error: Synthetic connection cut$/,
  );
});

async function freePort() {
  const server = createServer().listen(0, LOCALHOST);
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  server.close();
  await once(server, 'close');
  return address.port;
}

void test('closing a loopback stop connection leaves open an answer that shares its local port', async (t) => {
  const wire = await batchLoopback(
    {
      exchange: () => Promise.reject(new Error('unused')),
      stop: () => true,
    },
    IDS,
  );
  const localPort = await freePort();
  const { connect } = net;
  t.mock.method(net, 'connect', (options: NetConnectOpts) =>
    connect({ ...options, localPort }),
  );
  syncBuiltinESMExports();
  t.after(async () => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    await wire.close();
  });
  const answer = await wire.endpoint.connect(wire.destination, []);
  const { recv } = await within(answer.openBi(), SETTLE_MS);
  const stop = await wire.endpoint.connect(wire.destination, [
    ...Buffer.from(SESSION_STOP.alpn),
  ]);
  await within(stop.openBi(), SETTLE_MS);
  stop.close(HTTP_OVER_IROH.streamCloseCode, []);
  const read = recv.read(1).then(
    () => 'ended',
    () => 'failed',
  );
  assert.equal(await Promise.race([read, delay(CONNECTED_MS, 'open')]), 'open');
});
