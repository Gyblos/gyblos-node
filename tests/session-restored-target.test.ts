import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  BatchClientError,
  createBatchChannelClient,
  type BatchEndpoint,
} from '@gyblos/transport-iroh/batch-client';
import { createSessionTopUpClient } from '@gyblos/transport-iroh/batch-top-up-client';

import { batchDeferred } from './support/batch-deferred';

const seller = '34'.repeat(32);
const destination = {
  id: () => ({ toString: () => seller }),
  relayUrl: () => null,
};
const request: BatchChannelRequest = {
  version: BATCH_CHANNEL.version,
  requestId: '12'.repeat(16),
  method: BATCH_METHODS.SNAPSHOT,
  params: { channelId: '11111111111111111111111111111111' },
};

function fixture() {
  let connects = 0;
  const endpoint: BatchEndpoint<typeof destination> = {
    id: () => ({ toString: () => '56'.repeat(32) }),
    async connect() {
      connects++;
      return assert.fail('unexpected connection');
    },
  };
  return { endpoint, connects: () => connects };
}

void test('a deferred address still has to match the original seller before connecting', async () => {
  const f = fixture();
  const resolve = async () => ({
    ...destination,
    id: () => ({ toString: () => '78'.repeat(32) }),
  });
  const client = createBatchChannelClient(f.endpoint, resolve, seller);
  await assert.rejects(
    client.exchange(request),
    (error) =>
      error instanceof BatchClientError &&
      !error.sent &&
      error.code === PAID_EXECUTION_CODES.PEER,
  );
  await client.close();
  const topUp = createSessionTopUpClient(f.endpoint, resolve, seller);
  await assert.rejects(topUp.connect(), { code: PAID_EXECUTION_CODES.PEER });
  topUp.close();
  assert.equal(f.connects(), 0);
});
void test('cancelling a restored request while looking up the peer prevents a late dial', async () => {
  const f = fixture();
  const pending = batchDeferred<typeof destination>();
  const controller = new AbortController();
  let lookup: AbortSignal | undefined;
  const client = createBatchChannelClient(
    f.endpoint,
    (signal) => {
      lookup = signal;
      return pending.promise;
    },
    seller,
  );
  const rejected = assert.rejects(
    client.exchange(request, controller.signal),
    (error) =>
      error instanceof BatchClientError &&
      !error.sent &&
      error.code === PAID_EXECUTION_CODES.CANCELLED,
  );
  controller.abort();
  pending.resolve(destination);
  await rejected;
  await client.close();
  await client.settled();
  assert.equal(lookup?.aborted, true);
  assert.equal(f.connects(), 0);
});
void test('closing a top-up while its destination resolves prevents a late dial', async () => {
  const f = fixture();
  const pending = batchDeferred<typeof destination>();
  let lookup: AbortSignal | undefined;
  const client = createSessionTopUpClient(
    f.endpoint,
    (signal) => {
      lookup = signal;
      return pending.promise;
    },
    seller,
  );
  const rejected = assert.rejects(client.connect());
  client.close();
  pending.resolve(destination);
  await rejected;
  assert.equal(lookup?.aborted, true);
  assert.equal(f.connects(), 0);
});
