import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { createModelTokenizer } from '@gyblos/engine-ollama';
import {
  renderDeepSeekV41Conversation,
  renderDeepSeekV41Output,
} from '@gyblos/engine-ollama/deepseek-v41-encoding';
import { verifyInferenceUsage } from '@gyblos/inference/conversation';
import { recountedMeter } from '@gyblos/node/free-meter';
import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';
import {
  TOOL_CALLS_DONE,
  TOOL_CHOICES,
  type ToolCall,
  type ToolChatMessage,
  type ToolDefinition,
} from '@gyblos/protocol/tools';

import { deepseekV41 } from './support/deepseek-v41';

interface ToolVectors {
  artifactSha256: string;
  configSha256: string;
  encodingSha256: string;
  cases: {
    name: string;
    messages: ToolChatMessage[];
    tools?: ToolDefinition[];
    profileAccepted: boolean;
    profileError?: string;
    rendered?: string;
    inputTokens?: number;
  }[];
  outputs: {
    text: string;
    toolCalls: ToolCall[];
    rendered: string;
    outputTokens: number;
  }[];
}
const VECTORS: ToolVectors = JSON.parse(
  readFileSync(
    new URL('./fixtures/deepseek-v41-tool-vectors.json', import.meta.url),
    'utf8',
  ),
);
const accepted = VECTORS.cases.filter((item) => item.profileAccepted);
const refused = VECTORS.cases.filter((item) => !item.profileAccepted);

void test('DeepSeek V4.1 tool conversations render and count as encoding.py does', async () => {
  const { pin, vectors, artifacts } = await deepseekV41();
  assert.equal(VECTORS.artifactSha256, pin.sha256);
  assert.equal(VECTORS.configSha256, pin.configSha256);
  assert.equal(VECTORS.encodingSha256, vectors.encodingSha256);
  assert.equal(accepted.length, 10);
  const meter = createModelTokenizer(artifacts, pin);
  for (const { name, messages, tools, rendered, inputTokens } of accepted) {
    assert.equal(
      renderDeepSeekV41Conversation(messages, tools),
      rendered,
      name,
    );
    assert.equal(meter.chat(messages, tools), inputTokens, name);
  }
});

void test('DeepSeek V4.1 output with tool calls counts as encoding.py writes it', async () => {
  const { pin, artifacts } = await deepseekV41();
  const meter = createModelTokenizer(artifacts, pin);
  assert.equal(VECTORS.outputs.length, 3);
  for (const { text, toolCalls, rendered, outputTokens } of VECTORS.outputs) {
    assert.equal(renderDeepSeekV41Output(text, toolCalls), rendered);
    assert.equal(meter.output?.(text, toolCalls), outputTokens);
  }
  assert.equal(meter.output?.('OK.'), meter.count('OK.'));
});

void test('template-control text anywhere in a DeepSeek V4.1 tool conversation is refused', () => {
  assert.equal(refused.length, 7);
  for (const { name, messages, tools, profileError } of refused)
    assert.throws(
      () => renderDeepSeekV41Conversation(messages, tools),
      {
        code: ENGINE_ERROR_CODES.REJECTED,
        message: new RegExp(`^${profileError}`),
      },
      name,
    );
});

void test('split marker fragments in a DeepSeek V4.1 schema stay ordinary data', () => {
  for (const [open, close] of [
    ['<|', '|>'],
    ['<｜', '｜>'],
  ] as const) {
    const tools = [
      {
        name: 'clock-now',
        parameters: JSON.stringify({
          type: 'object',
          properties: { marker: { enum: [open, close] } },
        }),
      },
    ];
    assert.doesNotThrow(() =>
      renderDeepSeekV41Conversation(
        [{ role: 'user' as const, content: 'Hi' }],
        tools,
      ),
    );
  }
});

void test('ordinary pipe operators in DeepSeek V4.1 tool data are not control markup', () => {
  const code = 'let value = string <| 42 |> int';
  const toolCalls = [
    {
      id: 'a',
      name: 'clock-now',
      arguments: JSON.stringify({ code, [code]: [code] }),
    },
  ];
  assert.ok(renderDeepSeekV41Output('', toolCalls).includes(code));
  const rendered = renderDeepSeekV41Conversation(
    [
      { role: 'user', content: code },
      { role: 'assistant', content: '', toolCalls },
      { role: 'tool', toolCallId: 'a', content: code },
    ],
    [{ name: 'clock-now', description: code, parameters: '{}' }],
  );
  assert.ok(rendered.includes(`<tool_result>${code}</tool_result>`));
});

void test('every control token of the pinned DeepSeek V4.1 tokenizer is refused', async () => {
  const { artifacts } = await deepseekV41();
  const tokenizer: { added_tokens: { content: string }[] } = JSON.parse(
    artifacts.tokenizer,
  );
  assert.equal(tokenizer.added_tokens.length, 1283);
  for (const { content } of tokenizer.added_tokens)
    assert.throws(
      () =>
        renderDeepSeekV41Conversation([
          { role: 'user', content: `a${content}b` },
        ]),
      { code: ENGINE_ERROR_CODES.REJECTED },
      content,
    );
});

void test('DeepSeek V4.1 output refuses control markup in tool call arguments', async () => {
  const { pin, artifacts } = await deepseekV41();
  const meter = createModelTokenizer(artifacts, pin);
  assert.throws(
    () =>
      meter.output?.('', [
        {
          id: 'a',
          name: 'clock-now',
          arguments: JSON.stringify({ note: '<think>' }),
        },
      ]),
    { code: ENGINE_ERROR_CODES.REJECTED },
  );
});

void test('visible markup beside a valid DeepSeek V4.1 tool call still counts', async () => {
  const { pin, artifacts } = await deepseekV41();
  const meter = createModelTokenizer(artifacts, pin);
  assert.equal(
    meter.output?.('<image> visible', [
      { id: 'a', name: 'clock-now', arguments: '{}' },
    ]),
    26,
  );
});

void test('DeepSeek V4.1 refuses JSON nested deeper than its reference reads', () => {
  const nested = (depth: number) =>
    `{"a":${'['.repeat(depth)}${']'.repeat(depth)}}`;
  const call = (depth: number) => [
    { id: 'a', name: 'clock-now', arguments: nested(depth) },
  ];
  assert.match(renderDeepSeekV41Output('', call(500)), /clock-now/);
  for (const depth of [1_000, 30_000]) {
    assert.throws(() => renderDeepSeekV41Output('', call(depth)), {
      code: ENGINE_ERROR_CODES.REJECTED,
    });
    assert.throws(
      () =>
        renderDeepSeekV41Conversation(
          [{ role: 'user', content: 'Hi' }],
          [{ name: 'clock-now', parameters: nested(depth) }],
        ),
      { code: ENGINE_ERROR_CODES.REJECTED },
    );
  }
  assert.throws(
    () =>
      renderDeepSeekV41Output('', [
        {
          id: 'a',
          name: 'clock-now',
          arguments: `{"a":${nested(30_000)},"a":1}`,
        },
      ]),
    { code: ENGINE_ERROR_CODES.REJECTED },
  );
});

void test('DeepSeek V4.1 refuses tool turns that do not answer their calls', () => {
  const user = { role: 'user', content: 'Hi' } as const;
  const call = {
    role: 'assistant',
    content: '',
    toolCalls: [{ id: 'a', name: 'clock', arguments: '{}' }],
  } as const satisfies ToolChatMessage;
  const conversations: ToolChatMessage[][] = [
    [user, { ...call, toolCalls: [...call.toolCalls] }],
    [user, { role: 'tool', toolCallId: 'a', content: 'x' }],
    [
      user,
      { ...call, toolCalls: [...call.toolCalls] },
      { role: 'tool', toolCallId: 'b', content: 'x' },
    ],
  ];
  for (const messages of conversations)
    assert.throws(() => renderDeepSeekV41Conversation(messages), {
      code: ENGINE_ERROR_CODES.REJECTED,
    });
});

void test('tool choice none leaves the offered tools out of the DeepSeek V4.1 count', () => {
  const { messages, tools } = accepted[0]!;
  assert.equal(
    renderDeepSeekV41Conversation(messages, tools, TOOL_CHOICES.NONE),
    renderDeepSeekV41Conversation(messages),
  );
  assert.equal(
    renderDeepSeekV41Conversation(messages, tools, TOOL_CHOICES.REQUIRED),
    renderDeepSeekV41Conversation(messages, tools),
  );
});

void test('the buyer verifies the seller usage of a DeepSeek V4.1 tool call and refuses one token more', async () => {
  const { pin, artifacts } = await deepseekV41();
  const tokenizer = createModelTokenizer(artifacts, pin);
  const meter = recountedMeter(tokenizer);
  assert.equal(meter.supportsToolCalls, true);
  const { messages, tools } = accepted[1]!;
  const input = { messages, tools: tools!, maxTokens: 256 };
  const toolCalls = [{ id: 'a', name: tools![1]!.name, arguments: '{}' }];
  const usage = meter.usage(
    'Looking.',
    {
      inputTokens: 1,
      outputTokens: 1,
      totalDurationNs: 1,
      loadDurationNs: 1,
      inputDurationNs: 1,
      outputDurationNs: 1,
    },
    meter.chat(messages, tools),
    toolCalls,
  );
  assert.ok(usage);
  const result = {
    text: 'Looking.',
    toolCalls,
    usage,
    finishReason: TOOL_CALLS_DONE,
  } as const;
  assert.deepEqual(verifyInferenceUsage(input, result, tokenizer), usage);
  for (const field of ['inputTokens', 'outputTokens'] as const)
    assert.throws(() =>
      verifyInferenceUsage(
        input,
        { ...result, usage: { ...usage, [field]: usage[field] + 1 } },
        tokenizer,
      ),
    );
});
