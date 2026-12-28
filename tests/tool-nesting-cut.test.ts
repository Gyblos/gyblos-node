import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ROUTES } from '@gyblos/config';
import { createOllama } from '@gyblos/engine-ollama';
import { MODEL } from '@gyblos/engine-ollama/constants';
import { TOOL_LIMITS } from '@gyblos/protocol/tools';

const nested = (levels: number) =>
  `{"a":${'['.repeat(levels - 1)}${']'.repeat(levels - 1)}}`;
const call = (args: string) =>
  `<tool_call>\n{"name": "look", "arguments": ${args}}\n</tool_call>`;

async function answered(answer: string, size: number) {
  const parts = Array.from(
    { length: Math.ceil(answer.length / size) },
    (_, index) => ({
      response: answer.slice(index * size, (index + 1) * size),
      done: false,
    }),
  );
  const last = {
    response: '',
    done: true,
    done_reason: 'stop',
    prompt_eval_count: 1,
    eval_count: 1,
    total_duration: 1,
    load_duration: 0,
    prompt_eval_duration: 0,
    eval_duration: 1,
  };
  const released: string[] = [];
  const result = await createOllama('http://127.0.0.1:11434', async (url) =>
    String(url).endsWith(ROUTES.ollamaTags)
      ? Response.json({ models: [{ name: MODEL.name, digest: MODEL.digest }] })
      : new Response(
          [...parts, last]
            .map((frame) => JSON.stringify({ model: MODEL.name, ...frame }))
            .join('\n') + '\n',
        ),
  ).generate({
    messages: [{ role: 'user', content: 'Look' }],
    tools: [{ name: 'look', parameters: '{"type":"object"}' }],
    options: { parallel_tool_calls: false },
    maxTokens: 100,
    onText: async (fragment) => {
      released.push(fragment);
    },
  });
  return { result, released: released.join('') };
}

void test('an answer cut at its second call keeps a first call that holds 128 nested values', async () => {
  const deepest = nested(TOOL_LIMITS.jsonLevels);
  for (const size of [1, 12, 1000]) {
    const { result } = await answered(call(deepest) + call('{}'), size);
    assert.equal(result.uncounted, true);
    assert.deepEqual(
      result.toolCalls?.map((made) => made.arguments),
      [deepest],
    );
  }
});

void test('a first call nested too deep stays text when a second one follows', async () => {
  for (const levels of [TOOL_LIMITS.jsonLevels + 1, 2000]) {
    const answer = call(nested(levels)) + call('{}');
    for (const size of [12, 1000]) {
      const { result, released } = await answered(answer, size);
      assert.equal(result.toolCalls, undefined);
      assert.equal(result.text, answer);
      assert.equal(released, answer);
    }
  }
});
