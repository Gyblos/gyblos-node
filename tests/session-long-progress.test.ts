import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  AGENT_REQUEST_LIMITS,
  batchChannelDigest,
} from '@gyblos/protocol/batch-channel';
import { BATCH_STREAM } from '@gyblos/protocol/batch-stream';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { createBatchChannelClient } from '@gyblos/transport-iroh/batch-client';
import { IROH_DEADLINES } from '@gyblos/transport-iroh/constants';

import {
  batchMemoryPeer,
  batchStreamBytes,
  batchStreamFixture,
} from './support/batch-stream-fixture';

void test('a buyer refuses seller progress on a request within the former bounds', async () => {
  const f = await batchStreamFixture();
  const peer = batchMemoryPeer(
    batchStreamBytes(
      { ...f.header, sequence: 0, type: BATCH_STREAM.events.PROGRESS },
      { ...f.delta, sequence: 1 },
      { ...f.terminal, sequence: 2 },
    ),
  );
  const client = createBatchChannelClient(
    peer.endpoint,
    peer.destination,
    peer.destination.id().toString(),
    { now: () => f.request.params.quote.offer.issuedAt },
  );
  try {
    await assert.rejects(client.exchange(f.request), {
      code: SESSION_CODES.LIMIT,
    });
  } finally {
    await client.close();
    await client.settled();
  }
});

void test('a buyer stops a long request after the progress frame limit', async () => {
  const f = await batchStreamFixture();
  const request = {
    ...f.request,
    params: {
      ...f.request.params,
      input: {
        ...f.request.params.input,
        messages: [{ role: 'user' as const, content: 'x'.repeat(70 * 1024) }],
      },
    },
  };
  const header = {
    ...f.header,
    requestDigest: await batchChannelDigest(request),
  };
  const frames = Array.from(
    { length: AGENT_REQUEST_LIMITS.progressFrames + 1 },
    (_, sequence) => ({
      ...header,
      sequence,
      type: BATCH_STREAM.events.PROGRESS,
    }),
  );
  let progress = 0;
  const peer = batchMemoryPeer(batchStreamBytes(...frames));
  const client = createBatchChannelClient(
    peer.endpoint,
    peer.destination,
    peer.destination.id().toString(),
    {
      now: () => f.request.params.quote.offer.issuedAt,
      onProgress: () => {
        progress++;
      },
    },
  );
  try {
    await assert.rejects(client.exchange(request), {
      code: SESSION_CODES.LIMIT,
    });
    assert.equal(progress, AGENT_REQUEST_LIMITS.progressFrames);
  } finally {
    await client.close();
    await client.settled();
  }
});

void test('the buyer frame limit covers a seller reporting progress for the longest request', () => {
  assert.ok(
    AGENT_REQUEST_LIMITS.progressFrames * IROH_DEADLINES.engineProgressMs >=
      AGENT_REQUEST_LIMITS.maxRequestMs,
  );
});
