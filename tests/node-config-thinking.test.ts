import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  parseNodeConfig,
  type NodeConfigResult,
} from '@gyblos/node/node-config';

import { BASE, offer } from './support/node-config-fixtures';

const OPENAI_ENGINE =
  '{ kind = "openai", url = "https://api.example.com/v1", upstream_model = "acme-chat-small-2026", context_tokens = 131072';

function issuesOf(result: NodeConfigResult) {
  assert.equal(result.ok, false);
  return result.ok ? [] : result.issues;
}

void test('disable_thinking is removed, and its refusal names the keys that replace it', () => {
  assert.deepEqual(
    issuesOf(
      parseNodeConfig(
        BASE + offer({ engine: `${OPENAI_ENGINE}, disable_thinking = true }` }),
      ),
    ),
    [
      {
        code: 'REMOVED_KEY',
        path: 'offers[0].engine.disable_thinking',
        replacement:
          'thinking = "enable_thinking" (hosted) or "chat_template" (local), and reasoning = ["off"]',
      },
    ],
  );
});

void test('thinking names the switch of an openai engine and is refused elsewhere', () => {
  assert.deepEqual(
    issuesOf(
      parseNodeConfig(
        BASE +
          offer({
            engine:
              '{ kind = "anthropic", url = "https://api.example.com", context_tokens = 200000, thinking = "enable_thinking" }',
          }),
      ),
    ),
    [{ code: 'INVALID_VALUE', path: 'offers[0].engine.thinking' }],
  );
});

void test('a hosted or a local thinking switch is accepted on an openai engine', () => {
  for (const thinking of ['enable_thinking', 'chat_template']) {
    const result = parseNodeConfig(
      BASE + offer({ engine: `${OPENAI_ENGINE}, thinking = "${thinking}" }` }),
    );
    assert.ok(result.ok, JSON.stringify(result));
  }
});

void test('a non-off level on an openai offer needs a thinking switch', () => {
  assert.deepEqual(
    issuesOf(
      parseNodeConfig(
        BASE +
          offer({
            model: 'acme/chat-large',
            extra: 'custom = true\nreasoning = ["off", "high"]',
            engine: `${OPENAI_ENGINE} }`,
          }),
      ),
    ),
    [{ code: 'REASONING_NEEDS_THINKING', path: 'offers[0].reasoning' }],
  );
});

void test('a non-off level with a thinking switch is accepted on an openai offer', () => {
  const result = parseNodeConfig(
    BASE +
      offer({
        model: 'acme/chat-large',
        extra: 'custom = true\nreasoning = ["off", "high"]',
        engine: `${OPENAI_ENGINE}, thinking = "enable_thinking" }`,
      }),
  );
  assert.ok(result.ok, JSON.stringify(result));
});
