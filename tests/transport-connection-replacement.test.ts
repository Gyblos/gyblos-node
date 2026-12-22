import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  type BatchChannelRequest,
  type BatchChannelResult,
} from '@gyblos/protocol/batch-channel';
import { createBatchChannelClient } from '@gyblos/transport-iroh/batch-client';
import { serveIroh } from '@gyblos/transport-iroh/iroh-server';

import { batchDeferred } from './support/batch-deferred';
import { endpoint, within } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';

const CHANNEL = 'So11111111111111111111111111111111111111112';
const REPLY: BatchChannelResult = {
  snapshot: {
    channelId: CHANNEL,
    state: 'open',
    expiresAt: 1,
    cumulativeAtomic: '0',
    reservedAtomic: '0',
  },
};
const snapshot = (id: number): BatchChannelRequest => ({
  version: BATCH_CHANNEL.version,
  requestId: String(id).padStart(32, '0'),
  method: BATCH_METHODS.SNAPSHOT,
  params: { channelId: CHANNEL },
});

async function rig(answer: () => Promise<BatchChannelResult>) {
  const seller = await endpoint(undefined, [BATCH_CHANNEL.alpn]);
  const buyer = await endpoint();
  const server = serveIroh(
    seller,
    'http://127.0.0.1:1',
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    { exchange: answer },
  );
  const clients = [0, 1].map(() =>
    createBatchChannelClient(buyer, seller.addr(), seller.id().toString()),
  );
  return {
    first: clients[0]!,
    second: clients[1]!,
    async close() {
      for (const client of clients) await client.close();
      await buyer.close();
      await server.close();
    },
  };
}

void test(
  'a new connection of the same buyer takes the place of its quiet one',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { first, second, close } = await rig(async () => REPLY);
    t.after(close);
    await within(first.exchange(snapshot(1)));
    const reply = await within(second.exchange(snapshot(2)));
    assert.deepEqual(reply.result, REPLY);
  },
);

void test(
  'a new connection of the same buyer never cuts one that is answering',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const started = batchDeferred<void>();
    const finish = batchDeferred<void>();
    const { first, second, close } = await rig(async () => {
      started.resolve();
      await finish.promise;
      return REPLY;
    });
    t.after(close);
    const answering = first.exchange(snapshot(1));
    await within(started.promise);
    await assert.rejects(within(second.exchange(snapshot(2))));
    finish.resolve();
    assert.deepEqual((await within(answering)).result, REPLY);
  },
);
