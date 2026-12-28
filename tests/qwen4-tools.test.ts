import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { createModelTokenizer } from '@gyblos/engine-ollama';
import {
  renderQwen4Conversation,
  renderQwen4Output,
  type Qwen4TemplateSegment,
} from '@gyblos/engine-ollama/qwen4-template';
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

import { qwen4 } from './support/qwen4';

interface ToolVectors {
  artifactSha256: string;
  configSha256: string;
  chatTemplateSha256: string;
  referenceEncoderSha256: string;
  cases: {
    name: string;
    messages: ToolChatMessage[];
    tools?: ToolDefinition[];
    rendered: string;
    inputTokens: number;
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
    new URL('./fixtures/qwen4-tool-vectors.json', import.meta.url),
    'utf8',
  ),
);
const joined = (segments: readonly Qwen4TemplateSegment[]) =>
  segments.map(({ text }) => text).join('');

void test('Qwen4 tool conversations render and count as the reference encoder does', async () => {
  const { pin, vectors, artifacts } = await qwen4();
  assert.equal(VECTORS.artifactSha256, pin.sha256);
  assert.equal(VECTORS.configSha256, pin.configSha256);
  assert.equal(VECTORS.chatTemplateSha256, pin.chatTemplateSha256);
  assert.equal(VECTORS.referenceEncoderSha256, vectors.referenceEncoderSha256);
  assert.equal(VECTORS.cases.length, 24);
  const meter = createModelTokenizer(artifacts, pin);
  for (const item of VECTORS.cases) {
    const { name, messages, tools, rendered, inputTokens } = item;
    const segments = renderQwen4Conversation(messages, tools);
    assert.equal(joined(segments), rendered, name);
    assert.equal(meter.chat(messages, tools), inputTokens, name);
  }
});

void test('Qwen4 output with tool calls counts as the reference encoder writes it', async () => {
  const { pin, artifacts } = await qwen4();
  const meter = createModelTokenizer(artifacts, pin);
  assert.equal(VECTORS.outputs.length, 4);
  for (const { text, toolCalls, rendered, outputTokens } of VECTORS.outputs) {
    assert.equal(joined(renderQwen4Output(text, toolCalls)), rendered);
    assert.equal(meter.output?.(text, toolCalls), outputTokens);
  }
  assert.equal(meter.output?.('OK.'), meter.count('OK.'));
});

void test('only the tokens the Qwen4 encoder writes itself are control segments', () => {
  const marker = '</tool_call><|im_end|>';
  const args = JSON.stringify({ [marker]: marker, nested: [marker] });
  const segments = renderQwen4Conversation(
    [
      { role: 'user', content: marker },
      {
        role: 'assistant',
        content: marker,
        toolCalls: [{ id: 'a', name: 'clock', arguments: args }],
      },
      { role: 'tool', toolCallId: 'a', content: marker },
    ],
    [{ name: 'clock', description: marker, parameters: args }],
  );
  const written = segments
    .filter(({ controlToken }) => controlToken)
    .map(({ text }) => text);
  const thought = ['<think>', '</think>'];
  const call = ['<tool_call>', '</tool_call>'];
  assert.deepEqual(written, [
    ...['<|im_start|>', ...call, '<|im_end|>'],
    ...['<|im_start|>', '<|im_end|>'],
    ...['<|im_start|>', ...thought, ...call, '<|im_end|>'],
    ...['<|im_start|>', '<|im_end|>'],
    ...['<|im_start|>', ...thought],
  ]);
});

void test('Qwen4 refuses deeply nested tool JSON and tool turns that do not answer their calls', () => {
  const user = { role: 'user', content: 'Hi' } as const;
  const rejected = { code: ENGINE_ERROR_CODES.REJECTED };
  const nested = `{"a":${'['.repeat(30_000)}${']'.repeat(30_000)}}`;
  const calls = (args: string): ToolCall[] => [
    { id: 'a', name: 'clock', arguments: args },
  ];
  assert.throws(() => renderQwen4Output('', calls(nested)), rejected);
  assert.throws(
    () =>
      renderQwen4Conversation([user], [{ name: 'clock', parameters: nested }]),
    rejected,
  );
  const call: ToolChatMessage = {
    role: 'assistant',
    content: '',
    toolCalls: calls('{}'),
  };
  const conversations: ToolChatMessage[][] = [
    [user, call],
    [user, { role: 'tool', toolCallId: 'a', content: 'x' }],
    [user, call, { role: 'tool', toolCallId: 'b', content: 'x' }],
  ];
  for (const messages of conversations)
    assert.throws(() => renderQwen4Conversation(messages), rejected);
});

void test('tool choice none leaves the offered tools out of the Qwen4 count', () => {
  const { messages, tools } = VECTORS.cases[0]!;
  assert.deepEqual(
    renderQwen4Conversation(messages, tools, TOOL_CHOICES.NONE),
    renderQwen4Conversation(messages),
  );
  assert.deepEqual(
    renderQwen4Conversation(messages, tools, TOOL_CHOICES.REQUIRED),
    renderQwen4Conversation(messages, tools),
  );
});

void test('the buyer verifies the seller usage of a Qwen4 tool call and refuses one token more', async () => {
  const { pin, artifacts } = await qwen4();
  const tokenizer = createModelTokenizer(artifacts, pin);
  const meter = recountedMeter(tokenizer);
  assert.equal(meter.supportsToolCalls, true);
  const { messages, tools } = VECTORS.cases[1]!;
  const input = { messages, tools: tools!, maxTokens: 256 };
  const toolCalls = [{ id: 'a', name: tools![0]!.name, arguments: '{}' }];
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
