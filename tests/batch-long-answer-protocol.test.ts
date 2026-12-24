import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BATCH_CHANNEL,
  batchChannelResponse,
} from '@gyblos/protocol/batch-channel';
import {
  BATCH_STREAM,
  createBatchStreamVerifier,
} from '@gyblos/protocol/batch-stream';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { createBatchChannelClient } from '@gyblos/transport-iroh/batch-client';

import { batchLoopback } from './support/batch-loopback';
import { batchStreamFixture } from './support/batch-stream-fixture';

const CONTEXT = 262_144;
const LONGEST = 32_768;
const STANDARD = 4_096;
const MORE_DELTAS_THAN_ONE_MIB = 8_000;
const reasoning = undefined;

void test('a paid request may ask for 32,768 output tokens and no more', async () => {
  assert.equal(BATCH_CHANNEL.maxOutputTokens, LONGEST);
  await batchStreamFixture(reasoning, {
    maxTokens: LONGEST,
    contextTokens: CONTEXT,
  });
  await assert.rejects(
    batchStreamFixture(reasoning, {
      maxTokens: LONGEST + 1,
      contextTokens: CONTEXT,
    }),
  );
});

void test('the longest answer may arrive one token per event', async () => {
  const f = await batchStreamFixture(reasoning, {
    maxTokens: LONGEST,
    contextTokens: CONTEXT,
  });
  const verifier = await createBatchStreamVerifier(f.request);
  for (let sequence = 0; sequence < LONGEST; sequence++)
    await verifier.accept({ ...f.delta, sequence, text: 'word' });
  await verifier.accept({
    ...f.terminal,
    sequence: LONGEST,
    response: await batchChannelResponse(f.request, {
      value: { ...f.value, text: 'word'.repeat(LONGEST) },
      bill: f.bill,
    }),
  });
  verifier.finish();
});

void test('a request within 4,096 tokens keeps the 1 MiB answer budget', async () => {
  const f = await batchStreamFixture(reasoning, {
    maxTokens: STANDARD,
    contextTokens: CONTEXT,
  });
  const verifier = await createBatchStreamVerifier(f.request);
  await assert.rejects(
    async () => {
      for (let sequence = 0; sequence < MORE_DELTAS_THAN_ONE_MIB; sequence++)
        await verifier.accept({ ...f.delta, sequence, text: 'word' });
    },
    { code: SESSION_CODES.LIMIT },
  );
});

void test('a long answer crosses the seller and buyer transport past 1 MiB of events', async (t) => {
  const f = await batchStreamFixture(reasoning, {
    maxTokens: LONGEST,
    contextTokens: CONTEXT,
  });
  const text = 'word'.repeat(MORE_DELTAS_THAN_ONE_MIB);
  const wire = await batchLoopback(
    {
      exchange: async (_request, _peer, _signal, onDelta) => {
        for (let sent = 0; sent < MORE_DELTAS_THAN_ONE_MIB; sent++)
          await onDelta?.('word', BATCH_STREAM.events.DELTA);
        return { value: { ...f.value, text }, bill: f.bill };
      },
    },
    {
      buyerNodeId: f.request.params.quote.offer.buyerNodeId,
      sellerNodeId: f.request.params.quote.offer.nodeId,
    },
  );
  t.after(wire.close);
  const client = createBatchChannelClient(
    wire.endpoint,
    wire.destination,
    wire.destination.id().toString(),
    { now: () => f.request.params.quote.offer.issuedAt },
  );
  t.after(async () => {
    await client.close();
    await client.settled();
  });
  let received = '';
  const response = await client.exchange(f.request, undefined, async (part) => {
    received += part;
  });
  assert.ok(response.result);
  assert.equal(received, text);
});
