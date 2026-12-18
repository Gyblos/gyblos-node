// The buyer's chat boundary seals one timing per request: the same block reaches the diagnostic record and
// the in-process observer, and no prompt, answer or error text enters either.
import assert from 'node:assert/strict';
import test from 'node:test';

import { FREE_CHAT_ROLES, ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';
import { timedStep } from '@gyblos/runtime/request-timing';

const JSON_HEADERS = { 'content-type': 'application/json' };
const PROMPT_CANARY = 'SYNTHETIC-CANARY-prompt-7f3a';
const ANSWER_CANARY = 'SYNTHETIC-CANARY-answer-9c1d';
const ERROR_CANARY = 'SYNTHETIC-CANARY-error-2b8e';

function chatBody(prompt: string) {
  return {
    model: 'synthetic',
    messages: [{ role: FREE_CHAT_ROLES.USER, content: prompt }],
  };
}

void test('a completed request seals one timing shared by the diagnostic record and the observer', async () => {
  const api = await import('@gyblos/buyer/free-http');
  const records: DiagnosticRecord[] = [];
  const timings: unknown[] = [];
  const server = await api.startFreeBuyerHttp(
    async () => {
      await timedStep({ phase: 'catalog' }, async () => 'catalog');
      return {
        text: ANSWER_CANARY,
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: ENGINE_DONE_REASONS.STOP,
      };
    },
    {
      selection: { modelId: 'synthetic', variant: null, quantization: null },
      maxTokens: 10,
    },
    {
      port: 0,
      diagnostics: (record) => records.push(record),
      onRequestTiming: (timing) => timings.push(timing),
    },
  );
  try {
    const response = await fetch(server.url, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(chatBody(PROMPT_CANARY)),
    });
    assert.equal(response.status, 200);
    await response.text();
  } finally {
    await server.close();
  }
  assert.equal(timings.length, 1);
  const [record] = records.filter((item) => item.component === 'buyer-http');
  assert.ok(record, 'one buyer-http record');
  assert.deepEqual(record.timing, timings[0]);
  assert.deepEqual(
    record.timing?.steps.map((step) => step.phase),
    ['catalog', 'close'],
  );
  assert.equal(record.timing?.steps[0]?.code, 'STEP_OK');
  const serialized = JSON.stringify([records, timings]);
  assert.equal(serialized.includes(PROMPT_CANARY), false);
  assert.equal(serialized.includes(ANSWER_CANARY), false);
});

void test('a failed request records the failing step with a closed code and no error text', async () => {
  const api = await import('@gyblos/buyer/free-http');
  const records: DiagnosticRecord[] = [];
  const timings: { steps: { phase: string; code: string }[] }[] = [];
  const server = await api.startFreeBuyerHttp(
    async () => {
      await timedStep({ phase: 'quote-winner' }, async () => {
        throw new Error(`${ERROR_CANARY} ${PROMPT_CANARY}`);
      });
      return {
        text: '',
        usage: { inputTokens: 1, outputTokens: 0 },
        finishReason: ENGINE_DONE_REASONS.STOP,
      };
    },
    {
      selection: { modelId: 'synthetic', variant: null, quantization: null },
      maxTokens: 10,
    },
    {
      port: 0,
      diagnostics: (record) => records.push(record),
      onRequestTiming: (timing) => timings.push(timing),
    },
  );
  try {
    const response = await fetch(server.url, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(chatBody(PROMPT_CANARY)),
    });
    assert.notEqual(response.status, 200);
    await response.text();
  } finally {
    await server.close();
  }
  assert.equal(timings.length, 1);
  assert.deepEqual(
    timings[0]!.steps.map((step) => [step.phase, step.code]),
    [
      ['quote-winner', 'STEP_FAILED'],
      ['close', 'STEP_FAILED'],
    ],
  );
  const [record] = records.filter((item) => item.component === 'buyer-http');
  assert.ok(record?.timing, 'the failure record carries the timing');
  const serialized = JSON.stringify([records, timings]);
  assert.equal(serialized.includes(ERROR_CANARY), false);
  assert.equal(serialized.includes(PROMPT_CANARY), false);
});
