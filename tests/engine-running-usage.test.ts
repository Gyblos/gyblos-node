import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { test } from 'node:test';

import { createAnthropicEngine } from '@gyblos/engine-anthropic/engine';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import type { RunningUsage } from '@gyblos/protocol/engine';

import {
  COMPLETE,
  FAKE_ANTHROPIC_MODEL,
  startFakeAnthropic,
} from './support/fake-anthropic';
import { FAKE_OPENAI_MODEL, startFakeOpenAi } from './support/fake-openai';

const listed = (owned_by: string) => (response: ServerResponse) => {
  response
    .writeHead(200, { 'content-type': 'application/json' })
    .end(JSON.stringify({ data: [{ id: FAKE_OPENAI_MODEL, owned_by }] }));
};
const chunk = (
  choices: object[],
  completion_tokens?: number,
  details?: object,
) =>
  `data: ${JSON.stringify({
    choices,
    ...(completion_tokens === undefined
      ? {}
      : { usage: { prompt_tokens: 9, completion_tokens, ...details } }),
  })}\n\n`;
const said = (content: string, finish_reason: string | null = null) => [
  { index: 0, delta: { content }, finish_reason },
];
const RUNNING =
  chunk(said('one '), 1) +
  chunk(said('two'), 2) +
  chunk(said('', 'stop'), 3) +
  chunk([], 3, { completion_tokens_details: { reasoning_tokens: 1 } }) +
  'data: [DONE]\n\n';

async function openAi(
  owner: string,
  reply: (response: ServerResponse, attempt: number) => void,
) {
  let attempts = 0;
  const server = await startFakeOpenAi(
    (response) => reply(response, ++attempts),
    listed(owner),
  );
  const engine = createOpenAiEngine({
    base: server.base,
    model: FAKE_OPENAI_MODEL,
    contextTokens: 4096,
    recountable: false,
  });
  await engine.describe();
  const asked = () =>
    server.seen
      .filter((seen) => seen.url.endsWith('/chat/completions'))
      .map(
        (seen) =>
          (JSON.parse(seen.body) as { stream_options: unknown }).stream_options,
      );
  return { server, engine, asked };
}

const stream = (response: ServerResponse) => {
  response.writeHead(200, { 'content-type': 'text/event-stream' }).end(RUNNING);
};

void test('a vLLM server is asked for running counts and gives them after each text', async (t) => {
  const { server, engine, asked } = await openAi('vllm', stream);
  t.after(server.close);
  const events: unknown[] = [];
  const result = await engine.generate({
    prompt: 'synthetic',
    maxTokens: 8,
    onText: async (text) => {
      events.push(text);
    },
    onRunningUsage: ({ outputTokens }) => {
      events.push(outputTokens);
    },
  });
  assert.deepEqual(asked(), [
    { include_usage: true, continuous_usage_stats: true },
  ]);
  assert.deepEqual(events, ['one ', 1, 'two', 2, 3]);
  assert.equal(result.usage.outputTokens, 3);
  assert.equal(result.usage.reasoningTokens, 1);
});

void test('other servers never see the running count option', async (t) => {
  const { server, engine, asked } = await openAi('system', stream);
  t.after(server.close);
  await engine.generate({ prompt: 'synthetic', maxTokens: 8 });
  assert.deepEqual(asked(), [{ include_usage: true }]);
});

void test('a server that refuses the option is asked again without it, once', async (t) => {
  const { server, engine, asked } = await openAi('vllm', (response, attempt) =>
    attempt === 1 ? response.writeHead(400).end('{}') : stream(response),
  );
  t.after(server.close);
  for (let index = 0; index < 2; index++)
    assert.equal(
      (await engine.generate({ prompt: 'synthetic', maxTokens: 8 })).text,
      'one two',
    );
  assert.deepEqual(asked(), [
    { include_usage: true, continuous_usage_stats: true },
    { include_usage: true },
    { include_usage: true },
  ]);
});

void test('the Messages API gives the input count when the answer starts', async (t) => {
  const server = await startFakeAnthropic((response) => {
    response
      .writeHead(200, { 'content-type': 'text/event-stream' })
      .end(COMPLETE);
  });
  t.after(server.close);
  const reports: [RunningUsage, number][] = [];
  let pieces = 0;
  await createAnthropicEngine({
    base: server.base,
    model: FAKE_ANTHROPIC_MODEL,
    contextTokens: 4096,
    apiKey: 'synthetic',
  }).generate({
    prompt: 'synthetic',
    maxTokens: 8,
    onText: async () => {
      pieces++;
    },
    onRunningUsage: (usage) => {
      reports.push([usage, pieces]);
    },
  });
  assert.deepEqual(reports, [[{ inputTokens: 3 }, 0]]);
});
