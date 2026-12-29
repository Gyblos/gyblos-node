import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import {
  ENGINE_ERROR_CODES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';

import {
  DONE,
  FAKE_OPENAI_MODEL,
  sse,
  startFakeOpenAi,
  type Completion,
} from './support/fake-openai';

const event = (fields: Record<string, unknown>) =>
  sse({
    object: 'chat.completion.chunk',
    model: FAKE_OPENAI_MODEL,
    ...fields,
  });
const delta = (fields: Record<string, unknown>, finish: string | null = null) =>
  event({ choices: [{ index: 0, delta: fields, finish_reason: finish }] });
const answer = (text: string) => delta({ content: text });
const ended = () => delta({}, 'stop');
const counted = (completion: number, details?: Record<string, number>) =>
  event({
    choices: [],
    usage: {
      prompt_tokens: 3,
      completion_tokens: completion,
      ...(details ? { completion_tokens_details: details } : {}),
    },
  });
const streamOf =
  (body: string): Completion =>
  (response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' }).end(body);
  };
const engineAt = (base: string, thinking?: 'enable_thinking') =>
  createOpenAiEngine({
    base,
    model: FAKE_OPENAI_MODEL,
    contextTokens: 32_768,
    recountable: false,
    ...(thinking ? { thinking } : {}),
  });
function recorder() {
  const order: string[] = [];
  return {
    order,
    input: {
      onReasoning: async (text: string) => {
        order.push(`reasoning:${text}`);
      },
      onText: async (text: string) => {
        order.push(`text:${text}`);
      },
    },
  };
}

const chunks = (...content: unknown[]) => delta({ content });
const thinkChunk = (text: string) => ({
  type: 'thinking',
  thinking: [{ type: 'text', text }],
});

void test('a Mistral-style answer keeps the thinking in its content list out of an off answer and delivers it at a level', async () => {
  const server = await startFakeOpenAi(
    streamOf(
      chunks(thinkChunk('plan ')) +
        chunks(thinkChunk('steps'), { type: 'text', text: 'o' }) +
        answer('k') +
        ended() +
        counted(9, { reasoning_tokens: 6 }) +
        DONE,
    ),
  );
  try {
    const off = recorder();
    const plain = await engineAt(server.base).generate({
      prompt: 'synthetic',
      maxTokens: 64,
      ...off.input,
    });
    assert.equal(plain.text, 'ok');
    assert.equal(plain.reasoning, undefined);
    assert.deepEqual(off.order, ['text:o', 'text:k']);
    assert.equal(plain.usage.reasoningTokens, 6);

    const high = recorder();
    const thought = await engineAt(server.base, 'enable_thinking').generate({
      prompt: 'synthetic',
      maxTokens: 64,
      reasoning: REASONING_LEVELS.HIGH,
      ...high.input,
    });
    assert.equal(thought.text, 'ok');
    assert.equal(thought.reasoning, 'plan steps');
    assert.deepEqual(high.order, [
      'reasoning:plan ',
      'reasoning:steps',
      'text:o',
      'text:k',
    ]);
  } finally {
    await server.close();
  }
});

void test('a content list with a part the engine does not know is refused', async () => {
  for (const part of [
    { type: 'image_url', image_url: 'synthetic' },
    { type: 'text' },
    { type: 'thinking', thinking: 'synthetic' },
    'synthetic',
  ]) {
    const server = await startFakeOpenAi(
      streamOf(chunks(part) + answer('ok') + ended() + counted(2) + DONE),
    );
    try {
      await assert.rejects(
        engineAt(server.base).generate({ prompt: 'synthetic', maxTokens: 64 }),
        { code: ENGINE_ERROR_CODES.INVALID_RESPONSE },
      );
    } finally {
      await server.close();
    }
  }
});
