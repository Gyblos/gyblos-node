import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ROUTES } from '@gyblos/config';
import { createAnthropicEngine } from '@gyblos/engine-anthropic/engine';
import { MODEL } from '@gyblos/engine-ollama/constants';
import { createOllamaEngine } from '@gyblos/engine-ollama/engine';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import type {
  Engine,
  EngineInput,
  RunningUsage,
} from '@gyblos/protocol/engine';
import {
  TOOL_CALLS_DONE,
  TOOL_LIMITS,
  type ToolChoice,
} from '@gyblos/protocol/tools';

import {
  chunk,
  INTRO,
  LIMA,
  ONE,
  openAiArguments,
  openAiCall,
  openAiEnd,
  sse,
  streamed,
  TOOLS,
  UTC,
} from './support/two-call-stream';

function provider(events: readonly string[]) {
  const sent: Record<string, unknown>[] = [];
  const { stream, respond } = streamed(events);
  const fetchImpl: typeof fetch = async (url, init) => {
    if (String(url).endsWith(ROUTES.ollamaTags))
      return Response.json({
        models: [{ name: MODEL.name, digest: MODEL.digest }],
      });
    sent.push(JSON.parse(String(init?.body)));
    return respond();
  };
  return { fetchImpl, sent, stream };
}

const OPENAI_END = openAiEnd();
const block = (index: number, id: string) =>
  sse({
    type: 'content_block_start',
    index,
    content_block: { type: 'tool_use', id, name: 'get_time', input: {} },
  });
const inputJson = (index: number, partial_json: string) =>
  sse({
    type: 'content_block_delta',
    index,
    delta: { type: 'input_json_delta', partial_json },
  });
const frame = (response: string, done = false) =>
  `${JSON.stringify({
    model: MODEL.name,
    response,
    done,
    ...(done
      ? {
          done_reason: ENGINE_DONE_REASONS.STOP,
          prompt_eval_count: 9,
          eval_count: 7,
          total_duration: 3,
          load_duration: 0,
          prompt_eval_duration: 1,
          eval_duration: 2,
        }
      : {}),
  })}\n`;

const ENGINES: Record<
  string,
  {
    create: (fetchImpl: typeof fetch, sends?: boolean) => Engine;
    whole: string[];
    rest: string[];
    inputTokens?: number;
  }
> = {
  'an OpenAI-compatible engine': {
    create: (fetchImpl, sendsOneToolCall) =>
      createOpenAiEngine(
        {
          base: 'https://llm.example/v1',
          model: 'm',
          contextTokens: 8192,
          recountable: false,
          sendsOneToolCall,
        },
        fetchImpl,
      ),
    whole: [
      chunk({ content: INTRO }),
      openAiCall(0, 'a', '{"zone"'),
      openAiArguments(0, ':"UTC"}'),
      openAiCall(1, 'b'),
    ],
    rest: [openAiArguments(1, LIMA), ...OPENAI_END],
  },
  'an Anthropic engine': {
    create: (fetchImpl, sendsOneToolCall) =>
      createAnthropicEngine(
        {
          base: 'https://api.example',
          model: 'm',
          contextTokens: 8192,
          apiKey: 'synthetic',
          sendsOneToolCall,
        },
        fetchImpl,
      ),
    whole: [
      sse({ type: 'message_start', message: { usage: { input_tokens: 50 } } }),
      sse({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: INTRO },
      }),
      block(1, 'a'),
      inputJson(1, '{"zone"'),
      inputJson(1, ':"UTC"}'),
      block(2, 'b'),
    ],
    rest: [
      inputJson(2, LIMA),
      sse({
        type: 'message_delta',
        delta: { stop_reason: 'tool_use' },
        usage: { output_tokens: 90 },
      }),
      sse({ type: 'message_stop' }),
    ],
    inputTokens: 50,
  },
  Ollama: {
    create: (fetchImpl) =>
      createOllamaEngine('http://127.0.0.1:11434', fetchImpl),
    whole: [
      frame(INTRO),
      frame('\n<tool_call>\n{"name": "get_time", "arguments": {"zone"'),
      frame(': "UTC"}}\n</tool_call>'),
      frame('\n<tool_call>'),
    ],
    rest: [
      frame(
        '\n{"name": "get_time", "arguments": {"zone": "America/Lima"}}\n</tool_call>',
      ),
      frame('', true),
    ],
  },
};
type Asked = Partial<Omit<EngineInput, 'prompt' | 'messages'>>;
const asking = (over: Asked = {}): EngineInput => ({
  messages: [{ role: 'user' as const, content: 'Time in UTC and Lima?' }],
  tools: TOOLS,
  maxTokens: 100,
  ...over,
});

for (const [name, { create, whole, rest, inputTokens }] of Object.entries(
  ENGINES,
)) {
  void test(`${name} is stopped when the second call starts, and its first call is the answer`, async () => {
    const { fetchImpl, stream } = provider([...whole, ...rest]);
    const text: string[] = [];
    const running: RunningUsage[] = [];
    const result = await create(fetchImpl).generate(
      asking({
        options: ONE,
        onText: async (fragment) => {
          text.push(fragment);
        },
        onRunningUsage: (usage) => {
          running.push({ ...usage });
        },
      }),
    );
    assert.equal(text.join(''), INTRO);
    assert.equal(result.text, INTRO);
    assert.equal(result.finishReason, TOOL_CALLS_DONE);
    assert.equal(result.toolCalls?.length, 1);
    assert.equal(result.toolCalls?.[0]?.arguments, UTC);
    assert.equal(result.uncounted, true);
    assert.deepEqual(stream, { read: whole.length, cancelled: true });
    assert.equal(running.at(-1)?.inputTokens, inputTokens);
  });

  void test(`${name} delivers both calls with its own count when one at a time was not asked`, async () => {
    const { fetchImpl } = provider([...whole, ...rest]);
    const result = await create(fetchImpl).generate(asking());
    assert.deepEqual(
      result.toolCalls?.map((call) => call.arguments),
      [UTC, LIMA],
    );
    assert.equal(result.uncounted, undefined);
  });
}

const OPENAI = ENGINES['an OpenAI-compatible engine']!;

void test('a provider that counts its input only at the end still gives the first call', async () => {
  const { create, whole, rest } = ENGINES['an Anthropic engine']!;
  const started = sse({ type: 'message_start', message: {} });
  const { fetchImpl, stream } = provider([started, ...whole.slice(1), ...rest]);
  const result = await create(fetchImpl).generate(asking({ options: ONE }));
  assert.equal(result.toolCalls?.length, 1);
  assert.equal(stream.cancelled, true);
});

void test('calls opened together are read until the first one is whole', async () => {
  const opened = [openAiCall(0, 'a'), openAiCall(1, 'b')];
  const first = [openAiArguments(0, '{"zone"'), openAiArguments(0, ':"UTC"}')];
  const { fetchImpl, stream } = provider([
    ...opened,
    ...first,
    openAiArguments(1, LIMA),
    ...OPENAI_END,
  ]);
  const { toolCalls } = await OPENAI.create(fetchImpl).generate(
    asking({ options: ONE }),
  );
  assert.deepEqual(toolCalls, [{ id: 'a', name: 'get_time', arguments: UTC }]);
  assert.equal(stream.read, opened.length + first.length);
});

void test('a second call that writes first does not empty the first one', async () => {
  const { fetchImpl } = provider([
    openAiCall(0, 'a'),
    openAiCall(1, 'b'),
    openAiArguments(1, LIMA),
    openAiArguments(0, UTC),
    ...OPENAI_END,
  ]);
  const { toolCalls } = await OPENAI.create(fetchImpl).generate(
    asking({ options: ONE }),
  );
  assert.deepEqual(toolCalls, [{ id: 'a', name: 'get_time', arguments: UTC }]);
});

void test('an Anthropic first call without arguments ends when the second one writes its own', async () => {
  const { create, whole, rest } = ENGINES['an Anthropic engine']!;
  const events = [whole[0]!, block(0, 'a'), block(1, 'b'), inputJson(1, LIMA)];
  const { fetchImpl, stream } = provider([...events, ...rest]);
  const { toolCalls } = await create(fetchImpl).generate(
    asking({ options: ONE }),
  );
  assert.deepEqual(toolCalls, [{ id: 'a', name: 'get_time', arguments: '{}' }]);
  assert.equal(stream.read, events.length);
});

void test('a first call without arguments ends with the answer', async () => {
  for (const second of [LIMA, '']) {
    const { fetchImpl, stream } = provider([
      openAiCall(0, 'a'),
      openAiCall(1, 'b'),
      openAiArguments(1, second),
      ...OPENAI_END,
    ]);
    const finals: unknown[] = [];
    const result = await OPENAI.create(fetchImpl).generate(
      asking({ options: ONE, onFinalMetering: (text) => finals.push(text) }),
    );
    assert.deepEqual(result.toolCalls, [
      { id: 'a', name: 'get_time', arguments: '{}' },
    ]);
    assert.equal(result.uncounted, true);
    assert.equal(stream.read, 4);
    assert.deepEqual(finals, []);
  }
});

void test('a first call too large to deliver ends the answer as cut by length', async () => {
  const half = 'x'.repeat(TOOL_LIMITS.jsonBytes / 2);
  const { fetchImpl } = provider([
    chunk({ content: INTRO }),
    openAiCall(0, 'a', `{"zone":"${half}`),
    openAiArguments(0, `${half}"}`),
    openAiCall(1, 'b'),
    openAiArguments(1, LIMA),
    ...OPENAI_END,
  ]);
  const result = await OPENAI.create(fetchImpl).generate(
    asking({ options: ONE }),
  );
  assert.equal(result.text, INTRO);
  assert.equal(result.toolCalls, undefined);
  assert.equal(result.finishReason, ENGINE_DONE_REASONS.LENGTH);
  assert.equal(result.uncounted, true);
});

void test('an answer with one call keeps the count of its provider', async () => {
  const { fetchImpl } = provider([openAiCall(0, 'a', UTC), ...OPENAI_END]);
  const result = await OPENAI.create(fetchImpl).generate(
    asking({ options: ONE }),
  );
  assert.equal(result.toolCalls?.length, 1);
  assert.equal(result.uncounted, undefined);
  assert.equal(result.usage.outputTokens, 90);
});

async function body(name: string, over: Asked, sends = true) {
  const { create, whole, rest } = ENGINES[name]!;
  const { fetchImpl, sent } = provider([...whole, ...rest]);
  await create(fetchImpl, sends).generate(asking(over));
  return sent[0]!;
}

void test('an OpenAI-compatible engine receives the field only when its owner declares it, it is asked and tools are offered', async () => {
  const name = 'an OpenAI-compatible engine';
  const plain = await body(name, {});
  assert.equal(Object.hasOwn(plain, 'parallel_tool_calls'), false);
  assert.deepEqual(await body(name, { options: ONE }), {
    ...plain,
    parallel_tool_calls: false,
  });
  assert.deepEqual(await body(name, { options: ONE }, false), plain);
  assert.equal(
    Object.hasOwn(await bodyWithoutTools(OPENAI), 'parallel_tool_calls'),
    false,
  );
});
async function bodyWithoutTools({ create }: (typeof ENGINES)[string]) {
  const { fetchImpl, sent } = provider([
    chunk({ content: INTRO }, 'stop'),
    ...OPENAI_END.slice(1),
  ]);
  await create(fetchImpl, true).generate(
    asking({ options: ONE, tools: undefined }),
  );
  return sent[0]!;
}

void test('an Anthropic engine receives the limit inside the tool choice, except with a choice of none', async () => {
  const name = 'an Anthropic engine';
  const chosen = async (toolChoice: ToolChoice | undefined) =>
    (await body(name, { options: ONE, toolChoice })).tool_choice;
  const one = { disable_parallel_tool_use: true };
  assert.deepEqual(await chosen(undefined), { type: 'auto', ...one });
  assert.deepEqual(await chosen('auto'), { type: 'auto', ...one });
  assert.deepEqual(await chosen('required'), { type: 'any', ...one });
  assert.deepEqual(await chosen({ name: 'get_time' }), {
    type: 'tool',
    name: 'get_time',
    ...one,
  });
  assert.deepEqual(await chosen('none'), { type: 'none' });
  const undeclared = await body(name, { options: ONE }, false);
  assert.equal(Object.hasOwn(undeclared, 'tool_choice'), false);
});
