import assert from 'node:assert/strict';
import { test } from 'node:test';

import { batchChannelResponse } from '@gyblos/protocol/batch-channel';
import {
  BATCH_STREAM,
  createBatchStreamVerifier,
} from '@gyblos/protocol/batch-stream';
import {
  CONTROL_CODES,
  ENGINE_DONE_REASONS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import { parseFreeExecutionResult } from '@gyblos/protocol/execution-wire';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { parseSessionBlock } from '@gyblos/protocol/session-blocks';

import { batchStreamFixture } from './support/batch-stream-fixture';
import { block } from './support/session-blocks';

const KIB = 1024;

void test('an off quote refuses a reasoning event as a binding failure', async () => {
  const f = await batchStreamFixture();
  const verifier = await createBatchStreamVerifier(f.request);
  await assert.rejects(
    verifier.accept({
      ...f.header,
      sequence: 0,
      type: BATCH_STREAM.events.REASONING,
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
      type: BATCH_STREAM.events.REASONING,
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
    type: BATCH_STREAM.events.REASONING,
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
    type: BATCH_STREAM.events.REASONING,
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
      type: BATCH_STREAM.events.REASONING,
      text: chunk,
    });
  await assert.rejects(
    verifier.accept({
      ...f.header,
      sequence: sequence++,
      type: BATCH_STREAM.events.REASONING,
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
      type: BATCH_STREAM.events.REASONING,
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
    type: BATCH_STREAM.events.REASONING,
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

void test('an off refusal leaves the stream refusing every later event and the finish', async () => {
  const f = await batchStreamFixture();
  const verifier = await createBatchStreamVerifier(f.request);
  await assert.rejects(
    verifier.accept({
      ...f.header,
      sequence: 0,
      type: BATCH_STREAM.events.REASONING,
      text: 'think',
    }),
    { code: SESSION_CODES.BINDING },
  );
  await assert.rejects(verifier.accept({ ...f.delta, sequence: 1 }), {
    code: SESSION_CODES.INVALID,
  });
  await assert.rejects(verifier.accept(f.terminal), {
    code: SESSION_CODES.INVALID,
  });
  assert.throws(() => verifier.finish(), { code: SESSION_CODES.INVALID });
});

void test('a lone surrogate in reasoning is refused on the stream and in the terminal', async () => {
  const f = await batchStreamFixture(REASONING_LEVELS.HIGH);
  const verifier = await createBatchStreamVerifier(f.request);
  await assert.rejects(
    verifier.accept({
      ...f.header,
      sequence: 0,
      type: BATCH_STREAM.events.REASONING,
      text: '\uD800',
    }),
    { code: SESSION_CODES.INVALID },
  );
  await assert.rejects(
    batchChannelResponse(f.request, {
      value: { ...f.value, reasoning: 'ok\uDC00' },
      bill: f.bill,
    }),
    { code: SESSION_CODES.INVALID },
  );
});

void test('a reasoning event with a wrong sequence or request digest is a binding failure', async () => {
  const f = await batchStreamFixture(REASONING_LEVELS.HIGH);
  const skipped = await createBatchStreamVerifier(f.request);
  await assert.rejects(
    skipped.accept({
      ...f.header,
      sequence: 1,
      type: BATCH_STREAM.events.REASONING,
      text: 'think',
    }),
    { code: SESSION_CODES.BINDING },
  );
  const otherDigest = await createBatchStreamVerifier(f.request);
  await assert.rejects(
    otherDigest.accept({
      ...f.header,
      requestDigest: '44'.repeat(32),
      sequence: 0,
      type: BATCH_STREAM.events.REASONING,
      text: 'think',
    }),
    { code: SESSION_CODES.BINDING },
  );
});

void test('reasoning counts UTF-8 bytes against the stream bound', async () => {
  const f = await batchStreamFixture(REASONING_LEVELS.HIGH);
  const verifier = await createBatchStreamVerifier(f.request);
  const ascii = 'a'.repeat(BATCH_STREAM.deltaBytes);
  const wide = 'é'.repeat(BATCH_STREAM.deltaBytes / 2);
  let sequence = 0;
  for (let index = 0; index < 16; index++)
    await verifier.accept({
      ...f.header,
      sequence: sequence++,
      type: BATCH_STREAM.events.DELTA,
      text: ascii,
    });
  for (let index = 0; index < 16; index++)
    await verifier.accept({
      ...f.header,
      sequence: sequence++,
      type: BATCH_STREAM.events.REASONING,
      text: wide,
    });
  await assert.rejects(
    verifier.accept({
      ...f.header,
      sequence: sequence++,
      type: BATCH_STREAM.events.REASONING,
      text: 'b',
    }),
    { code: SESSION_CODES.LIMIT },
  );
});

void test('a session block checkpoint never carries terminal reasoning', () => {
  const terminal = {
    text: 'a',
    usage: block.usage,
    finishReason: ENGINE_DONE_REASONS.STOP,
  };
  const salt = 'ab'.repeat(32);
  assert.ok(parseSessionBlock({ ...block, terminal, salt }));
  assert.throws(
    () =>
      parseSessionBlock({
        ...block,
        terminal: { ...terminal, reasoning: 'think' },
        salt,
      }),
    { code: SESSION_CODES.INVALID },
  );
});

void test('terminal text and reasoning count UTF-8 bytes against the joint bound', async () => {
  const f = await batchStreamFixture(REASONING_LEVELS.HIGH);
  const wide = 'é'.repeat(64 * KIB);
  const fits = await batchChannelResponse(f.request, {
    value: { ...f.value, text: wide, reasoning: wide },
    bill: f.bill,
  });
  assert.ok(fits.result && 'value' in fits.result);
  await assert.rejects(
    batchChannelResponse(f.request, {
      value: { ...f.value, text: wide, reasoning: `${wide}a` },
      bill: f.bill,
    }),
    { code: SESSION_CODES.INVALID },
  );
});

void test('a reasoning event counts UTF-8 bytes against the per-event bound', async () => {
  const f = await batchStreamFixture(REASONING_LEVELS.HIGH);
  const verifier = await createBatchStreamVerifier(f.request);
  await assert.rejects(
    verifier.accept({
      ...f.header,
      sequence: 0,
      type: BATCH_STREAM.events.REASONING,
      text: 'é'.repeat(BATCH_STREAM.deltaBytes / 2 + 1),
    }),
    { code: SESSION_CODES.INVALID },
  );
});
