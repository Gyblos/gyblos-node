import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseNodeConfig } from '@gyblos/node/node-config';
import { sellerSettings } from '@gyblos/node/seller-settings';
import { REQUEST_OPTIONS } from '@gyblos/protocol/constants';

import { BASE, offer } from './support/node-config-fixtures';

const FREE = 'free = { daily_token_cap = 200000, per_buyer_cap = 5000 }';
const ENGINES = {
  ollama: '{ kind = "ollama", url = "http://127.0.0.1:11434" }',
  openai:
    '{ kind = "openai", url = "https://api.example.com/v1", context_tokens = 131072 }',
  anthropic:
    '{ kind = "anthropic", url = "https://api.example.com", api_key_env = "UPSTREAM_API_KEY", context_tokens = 200000 }',
} as const;
type Kind = keyof typeof ENGINES;
const ENVIRONMENT = { UPSTREAM_API_KEY: 'synthetic' };

const parsed = (kind: Kind, options?: string) =>
  parseNodeConfig(
    BASE +
      offer({
        model: 'qwen3:0.6b',
        engine: ENGINES[kind],
        pricing: FREE,
        extra: options === undefined ? '' : `options = ${options}`,
      }),
  );
function served(kind: Kind, options?: string) {
  const result = parsed(kind, options);
  assert.ok(result.ok, JSON.stringify(result));
  return sellerSettings(result.config, ENVIRONMENT).offers[0]?.offer.options;
}

void test('only Ollama serves request options without being told; an API engine serves the listed ones', () => {
  assert.deepEqual(
    served('ollama'),
    Object.values(REQUEST_OPTIONS).filter(
      (name) =>
        name !== REQUEST_OPTIONS.JSON_WITH_TOOLS &&
        name !== REQUEST_OPTIONS.PARALLEL_TOOL_CALLS,
    ),
  );
  assert.equal(served('openai'), undefined);
  assert.equal(served('anthropic'), undefined);
  assert.deepEqual(served('openai', '["seed", "top_p"]'), ['seed', 'top_p']);
  assert.deepEqual(served('anthropic', '["temperature"]'), ['temperature']);
  assert.deepEqual(served('openai', '["json_object", "json_with_tools"]'), [
    'json_object',
    'json_with_tools',
  ]);
  assert.deepEqual(served('anthropic', '["json_schema", "json_with_tools"]'), [
    'json_schema',
    'json_with_tools',
  ]);
});

void test('an empty list turns every option off', () => {
  for (const kind of ['ollama', 'openai', 'anthropic'] as const)
    assert.equal(served(kind, '[]'), undefined);
});

void test('an unknown or repeated option, and one the engine API does not have, is refused by its position', () => {
  for (const [kind, options, code, path] of [
    ['openai', '["temperature", "logprobs"]', 'INVALID_VALUE', '[1]'],
    ['openai', '["seed", "seed"]', 'DUPLICATE_VALUE', '[1]'],
    ['openai', '"seed"', 'WRONG_TYPE', ''],
    ['anthropic', '["temperature", "seed"]', 'INVALID_VALUE', '[1]'],
    ['anthropic', '["presence_penalty"]', 'INVALID_VALUE', '[0]'],
    ['anthropic', '["json_schema", "json_object"]', 'INVALID_VALUE', '[1]'],
    ['ollama', '["json_schema", "json_with_tools"]', 'INVALID_VALUE', '[1]'],
  ] as const) {
    const result = parsed(kind, options);
    assert.equal(result.ok, false, options);
    assert.deepEqual(
      result.ok ? [] : result.issues,
      [{ code, path: `offers[0].options${path}` }],
      options,
    );
  }
});
