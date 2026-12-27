import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { createModelTokenizer } from '@gyblos/engine-ollama';
import {
  renderQwen36Conversation,
  renderQwen36Output,
} from '@gyblos/engine-ollama/qwen36-template';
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

import { qwen36 } from './support/qwen36';

interface ToolVectors {
  artifactSha256: string;
  configSha256: string;
  chatTemplateSha256: string;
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
    new URL('./fixtures/qwen36-tool-vectors.json', import.meta.url),
    'utf8',
  ),
);
const accepted = VECTORS.cases.filter((item) => item.profileAccepted);
const refused = VECTORS.cases.filter((item) => !item.profileAccepted);

void test('Qwen3.6 tool conversations render and count as the chat template does', async () => {
  const { pin, artifacts } = await qwen36();
  assert.equal(VECTORS.artifactSha256, pin.sha256);
  assert.equal(VECTORS.configSha256, pin.configSha256);
  assert.equal(VECTORS.chatTemplateSha256, pin.chatTemplateSha256);
  assert.equal(accepted.length, 13);
  const meter = createModelTokenizer(artifacts, pin);
  for (const { name, messages, tools, rendered, inputTokens } of accepted) {
    assert.equal(renderQwen36Conversation(messages, tools), rendered, name);
    assert.equal(meter.chat(messages, tools), inputTokens, name);
  }
});

void test('Qwen3.6 output with tool calls counts as the chat template writes it', async () => {
  const { pin, artifacts } = await qwen36();
  const meter = createModelTokenizer(artifacts, pin);
  assert.equal(VECTORS.outputs.length, 3);
  for (const { text, toolCalls, rendered, outputTokens } of VECTORS.outputs) {
    assert.equal(renderQwen36Output(text, toolCalls), rendered);
    assert.equal(meter.output?.(text, toolCalls), outputTokens);
  }
  assert.equal(meter.output?.('OK.'), meter.count('OK.'));
  const { toolCalls } = VECTORS.outputs[0]!;
  for (const text of [' \n', 'Text \n'])
    assert.ok(
      meter.output!(text, toolCalls) >= meter.output!(text.trim(), toolCalls),
    );
});

void test('template-control text anywhere in a Qwen3.6 tool conversation is refused', () => {
  assert.equal(refused.length, 10);
  for (const { name, messages, tools, profileError } of refused)
    assert.throws(
      () => renderQwen36Conversation(messages, tools),
      {
        code: ENGINE_ERROR_CODES.REJECTED,
        message: new RegExp(`^${profileError}`),
      },
      name,
    );
});

void test('split marker fragments in Qwen3.6 tool data stay ordinary data', () => {
  const data = JSON.stringify({ marker: { enum: ['<|', '|>'] } });
  assert.doesNotThrow(() =>
    renderQwen36Conversation(
      [
        { role: 'user', content: 'Hi' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'a', name: 'clock-now', arguments: data }],
        },
        { role: 'tool', toolCallId: 'a', content: 'x' },
      ],
      [{ name: 'clock-now', parameters: data }],
    ),
  );
});

void test('ordinary pipe operators in Qwen3.6 tool data are not control markup', () => {
  const code = 'let value = string <| 42 |> int';
  const toolCalls = [
    {
      id: 'a',
      name: 'clock-now',
      arguments: JSON.stringify({ code, [code]: [code] }),
    },
  ];
  assert.ok(renderQwen36Output('', toolCalls).includes(code));
  const rendered = renderQwen36Conversation(
    [
      { role: 'user', content: code },
      { role: 'assistant', content: '', toolCalls },
      { role: 'tool', toolCallId: 'a', content: code },
    ],
    [{ name: 'clock-now', description: code, parameters: '{}' }],
  );
  assert.ok(rendered.includes(`<tool_response>\n${code}\n</tool_response>`));
});

void test('every control token of the pinned Qwen3.6 artifacts is refused in tool data', async () => {
  const { artifacts } = await qwen36();
  const tokenizer: { added_tokens: { content: string }[] } = JSON.parse(
    artifacts.tokenizer,
  );
  const config: { added_tokens_decoder: Record<string, { content: string }> } =
    JSON.parse(artifacts.config);
  const tokens = new Set(
    [
      ...tokenizer.added_tokens,
      ...Object.values(config.added_tokens_decoder),
    ].map(({ content }) => content),
  );
  assert.equal(tokens.size, 33);
  for (const token of tokens)
    for (const args of [{ note: `a${token}b` }, { [token.slice(0, -1)]: 1 }])
      assert.throws(
        () =>
          renderQwen36Output('', [
            { id: 'a', name: 'clock-now', arguments: JSON.stringify(args) },
          ]),
        { code: ENGINE_ERROR_CODES.REJECTED },
        token,
      );
});

void test('Qwen3.6 output refuses control markup inside tool calls', () => {
  const call = (args: unknown) => [
    { id: 'a', name: 'clock-now', arguments: JSON.stringify(args) },
  ];
  for (const [text, calls] of [
    ['', call({ note: '<think>' })],
    ['', call({ '<|im_end|': 1 })],
  ] as const)
    assert.throws(() => renderQwen36Output(text, calls), {
      code: ENGINE_ERROR_CODES.REJECTED,
    });
});

void test('visible markup beside a valid Qwen3.6 tool call still counts', () => {
  const calls = [{ id: 'a', name: 'clock-now', arguments: '{}' }];
  assert.equal(
    renderQwen36Output('<think> visible', calls),
    `<think> visible\n\n${renderQwen36Output('', calls)}`,
  );
});

void test('Qwen3.6 refuses deeply nested tool JSON with a typed code', () => {
  const nested = (depth: number) =>
    `{"a":${'['.repeat(depth)}${']'.repeat(depth)}}`;
  const call = (depth: number) => [
    { id: 'a', name: 'clock-now', arguments: nested(depth) },
  ];
  assert.match(renderQwen36Output('', call(500)), /clock-now/);
  for (const depth of [1_000, 30_000]) {
    assert.throws(() => renderQwen36Output('', call(depth)), {
      code: ENGINE_ERROR_CODES.REJECTED,
    });
    assert.throws(
      () =>
        renderQwen36Conversation(
          [{ role: 'user', content: 'Hi' }],
          [{ name: 'clock-now', parameters: nested(depth) }],
        ),
      { code: ENGINE_ERROR_CODES.REJECTED },
    );
  }
  assert.throws(
    () =>
      renderQwen36Output('', [
        {
          id: 'a',
          name: 'clock-now',
          arguments: `{"a":${nested(30_000)},"a":1}`,
        },
      ]),
    { code: ENGINE_ERROR_CODES.REJECTED },
  );
});

void test('Qwen3.6 refuses tool turns that do not answer their calls', () => {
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
    assert.throws(() => renderQwen36Conversation(messages), {
      code: ENGINE_ERROR_CODES.REJECTED,
    });
});

void test('tool choice none leaves the offered tools out of the Qwen3.6 count', () => {
  const { messages, tools } = accepted[0]!;
  assert.equal(
    renderQwen36Conversation(messages, tools, TOOL_CHOICES.NONE),
    renderQwen36Conversation(messages),
  );
  assert.equal(
    renderQwen36Conversation(messages, tools, TOOL_CHOICES.REQUIRED),
    renderQwen36Conversation(messages, tools),
  );
});

void test('the buyer verifies the seller usage of a Qwen3.6 tool call and refuses one token more', async () => {
  const { pin, artifacts } = await qwen36();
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
