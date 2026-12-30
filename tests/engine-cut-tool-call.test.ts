import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createAnthropicEngine } from '@gyblos/engine-anthropic/engine';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import {
  ENGINE_DONE_REASONS,
  ENGINE_ERROR_CODES,
} from '@gyblos/protocol/constants';
import { EngineError, type EngineInput } from '@gyblos/protocol/engine';

import * as anthropic from './support/fake-anthropic';
import * as openai from './support/fake-openai';

const MAX_TOKENS = 4096;
const PROMPT_TOKENS = 700;
const PARTIAL = '{"command":"cat > big.txt <<X line of code';
const INTRO = 'Writing the file.';
const REQUEST: EngineInput = {
  messages: [{ role: 'user', content: 'Write a long file' }],
  tools: [{ name: 'bash', parameters: '{"type":"object"}' }],
  maxTokens: MAX_TOKENS,
};
const OPENAI_CALL = openai.chunk('', {
  content: null,
  tool_calls: [
    { index: 0, id: 'c1', function: { name: 'bash', arguments: PARTIAL } },
  ],
});
const ANTHROPIC_CALL =
  anthropic.event('content_block_start', {
    index: 1,
    content_block: { type: 'tool_use', id: 'c1', name: 'bash', input: {} },
  }) +
  anthropic.event('content_block_delta', {
    index: 1,
    delta: { type: 'input_json_delta', partial_json: PARTIAL },
  }) +
  anthropic.blockStop(1);

async function fromOpenAi(body: string, request = REQUEST) {
  const server = await openai.startFakeOpenAi((response) => {
    response.writeHead(200, openai.HEADERS).end(body);
  });
  try {
    return await createOpenAiEngine({
      base: server.base,
      model: openai.FAKE_OPENAI_MODEL,
      contextTokens: 32_768,
      recountable: false,
    }).generate(request);
  } finally {
    await server.close();
  }
}
async function fromAnthropic(body: string, request = REQUEST) {
  const server = await anthropic.startFakeAnthropic((response) => {
    response.writeHead(200, anthropic.HEADERS).end(body);
  });
  try {
    return await createAnthropicEngine({
      base: server.base,
      model: anthropic.FAKE_ANTHROPIC_MODEL,
      contextTokens: 32_768,
      apiKey: 'synthetic',
    }).generate(request);
  } finally {
    await server.close();
  }
}

const TEXT_TOKENS = new Map([
  [INTRO, 5],
  ['', 1],
]);

const CASES = [
  {
    name: 'OpenAI-compatible, finish length',
    run: (text: string) =>
      fromOpenAi(
        (text ? openai.chunk(text) : '') +
          OPENAI_CALL +
          openai.finish('length') +
          openai.usage(PROMPT_TOKENS, MAX_TOKENS) +
          openai.DONE,
      ),
  },
  {
    name: 'OpenAI-compatible, finish tool_calls at the whole answer limit',
    run: (text: string) =>
      fromOpenAi(
        (text ? openai.chunk(text) : '') +
          OPENAI_CALL +
          openai.finish('tool_calls') +
          openai.usage(PROMPT_TOKENS, MAX_TOKENS) +
          openai.DONE,
      ),
  },
  {
    name: 'Anthropic, stop reason max_tokens',
    run: (text: string) =>
      fromAnthropic(
        anthropic.start(PROMPT_TOKENS) +
          (text
            ? anthropic.block() + anthropic.text(text) + anthropic.blockStop()
            : '') +
          ANTHROPIC_CALL +
          anthropic.end('max_tokens', MAX_TOKENS) +
          anthropic.STOP,
      ),
  },
];
for (const { name, run } of CASES)
  for (const text of [INTRO, ''])
    void test(`${name}: a cut tool call ${text ? 'after text' : 'alone'} ends as an answer cut by length`, async () => {
      const result = await run(text);
      assert.equal(result.finishReason, ENGINE_DONE_REASONS.LENGTH);
      assert.equal(result.text, text);
      assert.equal(result.toolCalls, undefined);
      assert.equal(result.usage.inputTokens, PROMPT_TOKENS);
      assert.equal(result.usage.outputTokens, TEXT_TOKENS.get(text));
      assert.equal(
        result.usage.outputTokens + (result.usage.additionalOutputTokens ?? 0),
        MAX_TOKENS,
      );
    });

void test('a malformed call below the answer limit is still an invalid engine answer', async () => {
  await assert.rejects(
    fromOpenAi(
      OPENAI_CALL +
        openai.finish('tool_calls') +
        openai.usage(PROMPT_TOKENS, 40) +
        openai.DONE,
    ),
    (error) =>
      error instanceof EngineError &&
      error.code === ENGINE_ERROR_CODES.INVALID_RESPONSE,
  );
});

const LONG_REQUEST = { ...REQUEST, maxTokens: 32_768 };
const openAiCall = (fragment: string) =>
  openai.chunk('', {
    content: null,
    tool_calls: [
      { index: 0, id: 'c1', function: { name: 'bash', arguments: fragment } },
    ],
  });

void test('a finished call with arguments over the wire limit ends as an answer cut by length', async () => {
  const command = JSON.stringify({ command: 'x'.repeat(40_000) });
  const oversized = [command.slice(0, -2), 'y'.repeat(40_000), '"}'];
  const result = await fromOpenAi(
    openai.chunk(INTRO) +
      oversized.map(openAiCall).join('') +
      openai.finish('tool_calls') +
      openai.usage(PROMPT_TOKENS, 20_000) +
      openai.DONE,
    LONG_REQUEST,
  );
  assert.equal(result.finishReason, ENGINE_DONE_REASONS.LENGTH);
  assert.equal(result.toolCalls, undefined);
  assert.equal(result.text, INTRO);
  assert.ok(result.usage.outputTokens < 10);
});

void test('a long answer streamed one token per event is read whole', async () => {
  const words = 10_000;
  const padding = 'x'.repeat(250);
  const openAiBody =
    openai.chunk('word ', { padding }).repeat(words) +
    openai.finish('stop') +
    openai.usage(PROMPT_TOKENS, words) +
    openai.DONE;
  assert.ok(openAiBody.length > 2 * 1024 * 1024);
  const first = await fromOpenAi(openAiBody, LONG_REQUEST);
  assert.equal(first.text.length, words * 5);
  const second = await fromAnthropic(
    anthropic.start(PROMPT_TOKENS) +
      anthropic.block() +
      (anthropic.text('word ') + `: ${padding}\n\n`).repeat(words) +
      anthropic.blockStop() +
      anthropic.end('end_turn', words) +
      anthropic.STOP,
    LONG_REQUEST,
  );
  assert.equal(second.text.length, words * 5);
});
