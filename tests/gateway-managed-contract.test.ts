import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  parseFreeNodes,
  safeChat,
  selectModel,
} from '@gyblos/gateway/contract';

import { sampleChat } from './support/gateway';

void test('only an explicit managed alias selects a paid Gyblos route', () => {
  assert.deepEqual(selectModel('managed/qwen'), {
    provider: 'managed',
    model: 'qwen',
  });
  assert.deepEqual(selectModel('qwen'), { provider: 'gyblos', model: 'qwen' });
  assert.equal(selectModel('openrouter/managed/qwen').provider, 'openrouter');
  for (const model of [
    'managed/',
    'managed/../qwen',
    'managed/qwen/foo',
    'managed//qwen',
  ])
    assert.throws(() => safeChat({ ...sampleChat, model }));
  assert.throws(() =>
    parseFreeNodes(
      JSON.stringify([
        {
          id: 'managed/qwen',
          node: 'c'.repeat(64),
          variant: null,
          quantization: null,
        },
      ]),
    ),
  );
});
