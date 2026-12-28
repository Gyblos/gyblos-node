import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseAnthropicChat } from '@gyblos/buyer/anthropic-chat';
import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import { parseFreeChat } from '@gyblos/buyer/free-chat';
import { parseToolOutput } from '@gyblos/engine-ollama/tool-template';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { observeControlReadiness } from '@gyblos/node/control-readiness';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import {
  parseToolMessage,
  parseTools,
  TOOL_LIMITS,
} from '@gyblos/protocol/tools';

import { freeSellerFixture, freeSellerSignal } from './support/free-seller';

const LEVELS = 128;
const DEEP = 20_000;
const nested = (levels: number) =>
  `{"a":${'['.repeat(levels - 1)}${']'.repeat(levels - 1)}}`;
const refused = { code: FREE_EXECUTION_CODES.INVALID };
const parameters = (levels: number) =>
  parseTools([{ name: 'look', parameters: nested(levels) }]);
const message = (levels: number) =>
  parseToolMessage(
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'call-1', name: 'look', arguments: nested(levels) }],
    },
    () => 'user',
    TOOL_LIMITS.jsonBytes,
  );

void test('a tool and a call hold 128 nested values at most', () => {
  assert.equal(parameters(LEVELS)[0]?.parameters, nested(LEVELS));
  assert.ok('toolCalls' in message(LEVELS));
  for (const levels of [LEVELS + 1, DEEP]) {
    assert.throws(() => parameters(levels), refused);
    assert.throws(() => message(levels), refused);
  }
});

void test('a call the model nests too deep stays text', () => {
  const tools = parameters(2);
  const written = (args: string) =>
    parseToolOutput(
      `<tool_call>\n{"name": "look", "arguments": ${args}}\n</tool_call>`,
      tools,
      () => 'call-1',
    );
  assert.equal(
    written(nested(LEVELS))?.toolCalls[0]?.arguments,
    nested(LEVELS),
  );
  for (const args of [nested(DEEP), JSON.stringify(nested(DEEP))])
    assert.equal(written(args), undefined);
});

const SELECTION = { modelId: 'synthetic', variant: null, quantization: null };
const user = { role: 'user', content: 'Hello' };
const openAi = (body: object) =>
  parseFreeChat(
    { model: 'synthetic', messages: [user], ...body },
    SELECTION,
    100,
  );
const anthropic = (body: object) =>
  parseAnthropicChat(
    { model: 'synthetic', max_tokens: 64, messages: [user], ...body },
    SELECTION,
    100,
  );

void test('the buyer refuses tools and calls nested too deep before it asks a seller', () => {
  for (const levels of [LEVELS + 1, DEEP]) {
    const schema: unknown = JSON.parse(nested(levels));
    const tools = { code: FREE_BUYER_CODES.INVALID, param: 'tools' };
    const calls = { code: FREE_BUYER_CODES.INVALID, param: 'messages' };
    const fn = { name: 'look', parameters: schema };
    assert.throws(
      () => openAi({ tools: [{ type: 'function', function: fn }] }),
      tools,
    );
    assert.throws(
      () => anthropic({ tools: [{ name: 'look', input_schema: schema }] }),
      tools,
    );
    const call = { name: 'look', arguments: nested(levels) };
    const asked = {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'c1', type: 'function', function: call }],
    };
    const answer = { role: 'tool', tool_call_id: 'c1', content: 'ok' };
    assert.throws(() => openAi({ messages: [user, asked, answer] }), calls);
    const use = { type: 'tool_use', id: 'c1', name: 'look', input: schema };
    const result = { type: 'tool_result', tool_use_id: 'c1', content: 'ok' };
    assert.throws(
      () =>
        anthropic({
          messages: [
            user,
            { role: 'assistant', content: [use] },
            { role: 'user', content: [result] },
          ],
        }),
      calls,
    );
  }
});

void test('a seller refuses a tool nested too deep before its engine, and its offer stays ready', async () => {
  const observed = observeControlReadiness(
    createOpenAiEngine(
      {
        model: 'm',
        contextTokens: 131_072,
        recountable: false,
        base: 'http://127.0.0.1:9/v1',
      },
      async () => assert.fail('The provider was called'),
    ),
    2_000,
    () => 1_000,
  );
  const f = await freeSellerFixture(undefined, { tools: true });
  f.options.engine = observed.reserve()!.engine;
  const request = await f.request(1);
  const tools = [{ name: 'look', parameters: nested(DEEP) }];
  await assert.rejects(
    f.service.respond(
      { ...request, input: { ...request.input, tools } },
      f.source.request.params.buyerNodeId,
      freeSellerSignal(),
    ),
    refused,
  );
  assert.equal(observed.readiness().validUntil, 2_000);
});
