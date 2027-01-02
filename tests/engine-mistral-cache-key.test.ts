import assert from 'node:assert/strict';
import test from 'node:test';

import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import type { ToolChatMessage } from '@gyblos/protocol/tools';

const MISTRAL = 'https://api.mistral.ai/v1';
const answer = [
  { choices: [{ index: 0, delta: { content: 'Hello' } }] },
  { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
  { choices: [], usage: { prompt_tokens: 100, completion_tokens: 2 } },
]
  .map((event) => `data: ${JSON.stringify(event)}\n\n`)
  .join('');

async function cacheKey(
  messages: readonly ToolChatMessage[],
  base = MISTRAL,
): Promise<unknown> {
  let sent: Record<string, unknown> | undefined;
  const engine = createOpenAiEngine(
    { base, model: 'synthetic', contextTokens: 4096, recountable: false },
    async (_input, init) => {
      sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(answer);
    },
  );
  await engine.generate({ messages, maxTokens: 8 });
  assert.ok(sent);
  return sent.prompt_cache_key;
}

const system: ToolChatMessage = { role: 'system', content: 'Be brief.' };
const first: ToolChatMessage = { role: 'user', content: 'private-canary' };
const later: ToolChatMessage[] = [
  { role: 'assistant', content: 'Hello' },
  { role: 'user', content: 'And now?' },
];

void test('every turn of a conversation sends Mistral the same cache key, and the key holds no text', async () => {
  const key = await cacheKey([system, first]);
  assert.match(String(key), /^[0-9a-f]{64}$/);
  assert.equal(await cacheKey([system, first, ...later]), key);
  const call = { id: 'call-1', name: 'read', arguments: '{}' };
  const tools: ToolChatMessage[] = [
    { role: 'assistant', content: '', toolCalls: [call] },
    { role: 'tool', toolCallId: call.id, content: 'result' },
  ];
  assert.equal(await cacheKey([system, first, ...tools, ...later]), key);
});

void test('system text added later in a conversation keeps its cache key', async () => {
  const key = await cacheKey([system, first]);
  const longer: ToolChatMessage = {
    role: 'system',
    content: `${system.content}\n\nA late reminder.`,
  };
  assert.equal(await cacheKey([longer, first, ...later]), key);
});

void test('a conversation that starts with other text gets another cache key', async () => {
  const key = await cacheKey([system, first]);
  const other: ToolChatMessage = { role: 'user', content: 'Another start' };
  assert.notEqual(await cacheKey([system, other]), key);
});

void test('only Mistral gets a cache key', async () => {
  assert.ok(await cacheKey([first], 'https://api.eu.mistral.ai/v1'));
  for (const base of [
    'https://api.openai.com/v1',
    'http://127.0.0.1:8000/v1',
    'https://notmistral.ai/v1',
    'https://mistral.ai.example.com/v1',
  ])
    assert.equal(await cacheKey([first], base), undefined, base);
});
