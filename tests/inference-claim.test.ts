import assert from 'node:assert/strict';
import { test } from 'node:test';

import { verifyInferenceClaim } from '@gyblos/inference/conversation';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import type { ChatTokenizer } from '@gyblos/protocol/engine';
import { INFERENCE_CODES } from '@gyblos/protocol/inference';
import { TOOL_CHOICES } from '@gyblos/protocol/tools';

const input = {
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'synthetic' }],
  maxTokens: 10,
};
const meter: ChatTokenizer = {
  input: () => 2,
  chat: () => 2,
  count: (text) => text.length,
};

void test('a sealed claim is accepted only with the buyer input count and a bounded output', () => {
  assert.deepEqual(
    verifyInferenceClaim(input, { inputTokens: 2, outputTokens: 10 }, meter),
    { inputTokens: 2, outputTokens: 10 },
  );
  for (const usage of [
    { inputTokens: 3, outputTokens: 1 },
    { inputTokens: 2, outputTokens: 11 },
    { inputTokens: 2, outputTokens: -1 },
    { inputTokens: 2, outputTokens: 1.5 },
  ])
    assert.throws(() => verifyInferenceClaim(input, usage, meter), {
      code: INFERENCE_CODES.INVALID,
    });
});

void test('a buyer that cannot recount tool calls refuses to pay a sealed tool turn', () => {
  const tools = {
    ...input,
    tools: [{ name: 'get_time', parameters: '{"type":"object"}' }],
    toolChoice: TOOL_CHOICES.AUTO,
  };
  assert.throws(
    () =>
      verifyInferenceClaim(tools, { inputTokens: 2, outputTokens: 1 }, meter),
    { code: INFERENCE_CODES.UNSUPPORTED },
  );
  assert.deepEqual(
    verifyInferenceClaim(
      tools,
      { inputTokens: 2, outputTokens: 1 },
      { ...meter, output: () => 1 },
    ),
    { inputTokens: 2, outputTokens: 1 },
  );
});
