import assert from 'node:assert/strict';
import { Server } from 'node:net';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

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
