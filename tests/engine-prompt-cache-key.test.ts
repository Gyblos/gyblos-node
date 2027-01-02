import assert from 'node:assert/strict';
import test from 'node:test';

import { createSellerEngine } from '@gyblos/node/engine-registry';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';
import type { ToolChatMessage } from '@gyblos/protocol/tools';

import { BASE, offer } from './support/node-config-fixtures';

const ENGINE =
  '{ kind = "openai", url = "https://api.example.com/v1", upstream_model = "acme-chat-small-2026", context_tokens = 131072';
const answer = [
  { choices: [{ index: 0, delta: { content: 'Hello' } }] },
  { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
  { choices: [], usage: { prompt_tokens: 100, completion_tokens: 2 } },
]
  .map((event) => `data: ${JSON.stringify(event)}\n\n`)
  .join('');

const parse = (engine: string) =>
  parseNodeConfig(
    BASE + offer({ model: 'acme/chat-small', extra: 'custom = true', engine }),
  );

async function sentBody(
  messages: readonly ToolChatMessage[],
  setting = ', prompt_cache_key = true',
) {
  const result = parse(`${ENGINE}${setting} }`);
  assert.ok(result.ok, JSON.stringify(result));
  const [configured] = result.config.offers;
  assert.ok(configured);
  let sent: unknown;
  const { engine } = createSellerEngine(
    {
      index: 0,
      model: configured.model,
      engine: configured.engine,
      reasoning: [REASONING_LEVELS.OFF],
    },
    {
      environment: {},
      fetch: async (_input, init) => {
        sent = JSON.parse(String(init?.body));
        return new Response(answer);
      },
    },
  );
  await engine.generate({ messages, maxTokens: 8 });
  assert.ok(typeof sent === 'object' && sent !== null);
  return new Map<string, unknown>(Object.entries(sent));
}

const cacheKey = async (messages: readonly ToolChatMessage[]) =>
  (await sentBody(messages)).get('prompt_cache_key');

const system: ToolChatMessage = { role: 'system', content: 'Be brief.' };
const first: ToolChatMessage = { role: 'user', content: 'private-canary' };
const later: ToolChatMessage[] = [
  { role: 'assistant', content: 'Hello' },
  { role: 'user', content: 'And now?' },
];

void test('an offer with prompt_cache_key sends the same key on every turn of a conversation, and the key holds no text', async () => {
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

void test('system text added later in a conversation keeps its prompt cache key', async () => {
  const longer: ToolChatMessage = {
    role: 'system',
    content: `${system.content}\n\nA late reminder.`,
  };
  const key = await cacheKey([system, first]);
  assert.ok(key);
  assert.equal(await cacheKey([longer, first, ...later]), key);
});

void test('a conversation that starts with other text gets another prompt cache key', async () => {
  const other: ToolChatMessage = { role: 'user', content: 'Another start' };
  const key = await cacheKey([system, first]);
  assert.ok(key);
  assert.notEqual(await cacheKey([system, other]), key);
});

void test('an offer that does not turn prompt_cache_key on sends no key', async () => {
  for (const setting of ['', ', prompt_cache_key = false'])
    assert.equal(
      (await sentBody([first], setting)).has('prompt_cache_key'),
      false,
      setting,
    );
});

void test('prompt_cache_key takes only true or false, and only on an openai engine', () => {
  const issues = (engine: string) => {
    const result = parse(engine);
    return result.ok ? [] : result.issues;
  };
  const path = 'offers[0].engine.prompt_cache_key';
  assert.deepEqual(issues(`${ENGINE}, prompt_cache_key = "yes" }`), [
    { code: 'WRONG_TYPE', path },
  ]);
  assert.deepEqual(
    issues(
      '{ kind = "anthropic", url = "https://api.example.com", context_tokens = 200000, prompt_cache_key = true }',
    ),
    [{ code: 'INVALID_VALUE', path }],
  );
});
