import assert from 'node:assert/strict';
import { Server } from 'node:net';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { HTTP_OVER_IROH } from '@gyblos/transport-iroh/constants';

import { batchLoopback } from './support/batch-loopback';

const IDS = { buyerNodeId: 'a'.repeat(64), sellerNodeId: 'b'.repeat(64) };
const SETTLE_MS = 5_000;
const CONNECTED_MS = 100;

function within<T>(work: Promise<T>) {
  return Promise.race([
    work,
    new Promise<never>((_resolve, reject) => {
      setTimeout(
        () => reject(new Error('openBi never settled')),
        SETTLE_MS,
      ).unref();
    }),
  ]);
}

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
    within(opening),
    /^Error: Synthetic (stream|connection) closed$/,
  );
});

void test('a closed loopback connection refuses new streams', async (t) => {
  const { wire, connection } = await loopbackConnection();
  t.after(wire.close);
  connection.close(HTTP_OVER_IROH.streamCloseCode, []);
  await assert.rejects(
    within(connection.openBi()),
    /^Error: Synthetic connection closed$/,
  );
});

void test('a loopback stream rejects when its connection closes during the server handoff', async (t) => {
  const { wire, connection } = await loopbackConnection();
  const emit = Server.prototype.emit;
  const held: (() => void)[] = [];
  Server.prototype.emit = function (
    this: Server,
    event: string | symbol,
    ...args: unknown[]
  ) {
    if (event !== 'connection') return emit.call(this, event, ...args);
    held.push(() => emit.call(this, event, ...args));
    return true;
  };
  t.after(async () => {
    Server.prototype.emit = emit;
    for (const release of held) release();
    await wire.close();
  });
  const opening = connection.openBi();
  while (!held.length) await delay(1);
  await delay(CONNECTED_MS);
  connection.close(HTTP_OVER_IROH.streamCloseCode, []);
  await assert.rejects(within(opening), /^Error: Synthetic stream closed$/);
});
