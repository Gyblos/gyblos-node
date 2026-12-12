import assert from 'node:assert/strict';
import test from 'node:test';

import { profileNames } from '@gyblos/node/agent-setup';

void test('Codex profile names depend on each model id, never on the order the models are listed in', () => {
  const models = [
    { id: 'qwen/qwen3:8b', maxOutputTokens: 10 },
    { id: 'qwen/qwen3-8b', maxOutputTokens: 10 },
    { id: 'Qwen3', maxOutputTokens: 10 },
    { id: 'qwen3', maxOutputTokens: 10 },
    { id: 'gpt-oss-20b', maxOutputTokens: 10 },
  ];
  const forward = profileNames(models);
  const backward = profileNames([...models].reverse()).reverse();
  assert.deepEqual(forward, backward);
  assert.deepEqual(forward, [
    'gyblos-qwen-qwen3-8b-2',
    'gyblos-qwen-qwen3-8b',
    'gyblos-Qwen3',
    'gyblos-qwen3-2',
    'gyblos-gpt-oss-20b',
  ]);
});

void test('a unique id keeps its plain name when other ids differ from it only in case and punctuation', () => {
  const names = profileNames([
    { id: 'a-b', maxOutputTokens: 10 },
    { id: 'a-b-2', maxOutputTokens: 10 },
    { id: 'A-b', maxOutputTokens: 10 },
  ]);
  assert.equal(names[1], 'gyblos-a-b-2');
  assert.equal(
    new Set(names.map((name) => name.toLowerCase())).size,
    names.length,
  );
});
