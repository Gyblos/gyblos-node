import assert from 'node:assert/strict';
import { test } from 'node:test';

import { batchChannelResponse } from '@gyblos/protocol/batch-channel';
import {
  BATCH_STREAM,
  createBatchStreamVerifier,
} from '@gyblos/protocol/batch-stream';
import { CONTROL_CODES, REASONING_LEVELS } from '@gyblos/protocol/constants';
import { parseFreeExecutionResult } from '@gyblos/protocol/execution-wire';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchStreamFixture } from './support/batch-stream-fixture';

const KIB = 1024;

void test('an off quote refuses a reasoning event as a binding failure', async () => {
  const f = await batchStreamFixture();
  const verifier = await createBatchStreamVerifier(f.request);
  await assert.rejects(
    verifier.accept({
      ...f.header,
      sequence: 0,
      type: 'reasoning',
      text: 'think',
    }),
    { code: SESSION_CODES.BINDING },
  );
});

void test('a high quote streams reasoning before text, and the terminal repeats both', async () => {
  const f = await batchStreamFixture(REASONING_LEVELS.HIGH);
  const verifier = await createBatchStreamVerifier(f.request);
  assert.deepEqual(
    await verifier.accept({
      ...f.header,
      sequence: 0,
      type: 'reasoning',
      text: 'think',
    }),
    { reasoning: 'think' },
  );
  assert.deepEqual(await verifier.accept({ ...f.delta, sequence: 1 }), {
    delta: 'ok!',
  });
  const response = await batchChannelResponse(f.request, {
    value: { ...f.value, reasoning: 'think' },
    bill: f.bill,
  });
  const accepted = await verifier.accept({
    ...f.header,
    sequence: 2,
    type: BATCH_STREAM.events.TERMINAL,
    response,
  });
  assert.deepEqual(accepted.terminal, response);
  verifier.finish();
});

void test('the terminal reasoning must equal the joined reasoning deltas', async () => {
  const f = await batchStreamFixture(REASONING_LEVELS.HIGH);
  const verifier = await createBatchStreamVerifier(f.request);
  await verifier.accept({
    ...f.header,
    sequence: 0,
    type: 'reasoning',
    text: 'think',
  });
  const response = await batchChannelResponse(f.request, {
    value: { ...f.value, reasoning: 'thinking' },
    bill: f.bill,
  });
  await assert.rejects(
    verifier.accept({
      ...f.header,
      sequence: 1,
      type: BATCH_STREAM.events.TERMINAL,
      response,
    }),
    { code: SESSION_CODES.BINDING },
  );
});

void test('reasoning streamed without any terminal reasoning is a binding failure', async () => {
  const f = await batchStreamFixture(REASONING_LEVELS.HIGH);
  const verifier = await createBatchStreamVerifier(f.request);
  await verifier.accept({
    ...f.header,
    sequence: 0,
    type: 'reasoning',
    text: 'think',
  });
  const response = await batchChannelResponse(f.request, {
    value: f.value,
    bill: f.bill,
  });
  await assert.rejects(
    verifier.accept({
      ...f.header,
      sequence: 1,
      type: BATCH_STREAM.events.TERMINAL,
      response,
    }),
    { code: SESSION_CODES.BINDING },
  );
});

void test('terminal reasoning that the stream never delivered is a binding failure', async () => {
  const f = await batchStreamFixture(REASONING_LEVELS.HIGH);
  const verifier = await createBatchStreamVerifier(f.request);
  await verifier.accept({ ...f.delta, sequence: 0 });
  const response = await batchChannelResponse(f.request, {
    value: { ...f.value, reasoning: 'think' },
    bill: f.bill,
  });
  await assert.rejects(
    verifier.accept({
      ...f.header,
      sequence: 1,
      type: BATCH_STREAM.events.TERMINAL,
      response,
    }),
    { code: SESSION_CODES.BINDING },
  );
});

void test('an off quote refuses a terminal that carries reasoning', async () => {
  const f = await batchStreamFixture();
  await assert.rejects(
    batchChannelResponse(f.request, {
      value: { ...f.value, reasoning: 'think' },
      bill: f.bill,
    }),
    { code: SESSION_CODES.INVALID },
  );
});

void test('an empty terminal reasoning is refused as an invalid response', async () => {
  const f = await batchStreamFixture(REASONING_LEVELS.HIGH);
  await assert.rejects(
    batchChannelResponse(f.request, {
      value: { ...f.value, reasoning: '' },
      bill: f.bill,
    }),
    { code: SESSION_CODES.INVALID },
  );
});

void test('reasoning and text share one output bound on the stream', async () => {
  const f = await batchStreamFixture(REASONING_LEVELS.HIGH);
  const verifier = await createBatchStreamVerifier(f.request);
  const chunk = 'a'.repeat(8 * KIB);
  let sequence = 0;
  for (let index = 0; index < 16; index++)
    await verifier.accept({
      ...f.header,
      sequence: sequence++,
      type: BATCH_STREAM.events.DELTA,
      text: chunk,
    });
  for (let index = 0; index < 16; index++)
    await verifier.accept({
      ...f.header,
      sequence: sequence++,
      type: 'reasoning',
      text: chunk,
    });
  await assert.rejects(
    verifier.accept({
      ...f.header,
      sequence: sequence++,
      type: 'reasoning',
      text: 'b',
    }),
    { code: SESSION_CODES.LIMIT },
  );
});

void test('a reasoning event over the delta bound is refused like an oversized text delta', async () => {
  const f = await batchStreamFixture(REASONING_LEVELS.HIGH);
  const oversized = 'a'.repeat(BATCH_STREAM.deltaBytes + 1);
  const textVerifier = await createBatchStreamVerifier(f.request);
  await assert.rejects(
    textVerifier.accept({
      ...f.header,
      sequence: 0,
      type: BATCH_STREAM.events.DELTA,
      text: oversized,
    }),
    { code: SESSION_CODES.INVALID },
  );
  const reasoningVerifier = await createBatchStreamVerifier(f.request);
  await assert.rejects(
    reasoningVerifier.accept({
      ...f.header,
      sequence: 0,
      type: 'reasoning',
      text: oversized,
    }),
    { code: SESSION_CODES.INVALID },
  );
});

void test('a reasoning-only answer is valid when its reasoning was delivered', async () => {
  const f = await batchStreamFixture(REASONING_LEVELS.HIGH);
  const verifier = await createBatchStreamVerifier(f.request);
  await verifier.accept({
    ...f.header,
    sequence: 0,
    type: 'reasoning',
    text: 'think',
  });
  const response = await batchChannelResponse(f.request, {
    value: { ...f.value, text: '', reasoning: 'think' },
    bill: f.bill,
  });
  const accepted = await verifier.accept({
    ...f.header,
    sequence: 1,
    type: BATCH_STREAM.events.TERMINAL,
    response,
  });
  assert.deepEqual(accepted.terminal, response);
  verifier.finish();
});

void test('a terminal keeps text and reasoning within one output bound', async () => {
  const f = await batchStreamFixture(REASONING_LEVELS.HIGH);
  const half = 'a'.repeat(128 * KIB);
  const fits = await batchChannelResponse(f.request, {
    value: { ...f.value, text: half, reasoning: 'b'.repeat(128 * KIB) },
    bill: f.bill,
  });
  assert.ok(fits.result && 'value' in fits.result);
  await assert.rejects(
    batchChannelResponse(f.request, {
      value: { ...f.value, text: half, reasoning: 'b'.repeat(128 * KIB + 1) },
      bill: f.bill,
    }),
    { code: SESSION_CODES.INVALID },
  );
});

void test('the free execution result never carries reasoning', () => {
  assert.throws(
    () =>
      parseFreeExecutionResult({
        text: 'ok',
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: 'stop',
        reasoning: 'think',
      }),
    { code: CONTROL_CODES.INVALID },
  );
});
