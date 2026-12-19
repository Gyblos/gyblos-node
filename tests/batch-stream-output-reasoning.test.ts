import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBatchStreamOutput } from '@gyblos/node/batch-stream-output';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

const KIB = 1024;

function sinks() {
  const text: string[] = [];
  const reasoning: string[] = [];
  return {
    text,
    reasoning,
    deliver: async (chunk: string) => {
      text.push(chunk);
    },
    deliverReasoning: async (chunk: string) => {
      reasoning.push(chunk);
    },
  };
}

void test('the output relays reasoning through its own channel and checks it against the delivered reasoning', async () => {
  const sink = sinks();
  const output = createBatchStreamOutput(
    DECLARED_METER,
    1000,
    new AbortController().signal,
    sink.deliver,
    () => {},
    sink.deliverReasoning,
  );
  await output.onReasoning('think');
  await output.onText('ok');
  output.complete('ok', 'think');
  assert.deepEqual(sink.reasoning, ['think']);
  assert.deepEqual(sink.text, ['ok']);
});

void test('complete refuses a reasoning value the stream did not deliver', async () => {
  const sink = sinks();
  const output = createBatchStreamOutput(
    DECLARED_METER,
    1000,
    new AbortController().signal,
    sink.deliver,
    () => {},
    sink.deliverReasoning,
  );
  await output.onReasoning('think');
  await output.onText('ok');
  assert.throws(() => output.complete('ok', 'other'), {
    code: PAID_EXECUTION_CODES.ENGINE,
  });
});

void test('reasoning and text together may not exceed the output bound', async () => {
  const sink = sinks();
  const output = createBatchStreamOutput(
    DECLARED_METER,
    1_000_000,
    new AbortController().signal,
    sink.deliver,
    () => {},
    sink.deliverReasoning,
  );
  const delta = 'a'.repeat(8 * KIB);
  for (let index = 0; index < 16; index++) await output.onText(delta);
  for (let index = 0; index < 16; index++) await output.onReasoning(delta);
  await assert.rejects(output.onReasoning('b'), {
    code: ENGINE_ERROR_CODES.INVALID_RESPONSE,
  });
});
