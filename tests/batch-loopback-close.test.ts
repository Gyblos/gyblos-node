import assert from 'node:assert/strict';
import test from 'node:test';

import { HTTP_OVER_IROH } from '@gyblos/transport-iroh/constants';

import { batchLoopback } from './support/batch-loopback';

const IDS = { buyerNodeId: 'a'.repeat(64), sellerNodeId: 'b'.repeat(64) };
const SETTLE_MS = 5_000;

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
