import assert from 'node:assert/strict';
import { test } from 'node:test';

import { menuGroups } from '@gyblos/desktop/model-menu-groups';
import { modelTitle } from '@gyblos/desktop/model-title';
import type { CatalogModel } from '@gyblos/desktop/model-types';
import { MODEL_SOURCE } from '@gyblos/desktop/ui-constants';

const offer = (id: string, name: string, contextTokens: number) =>
  ({
    id,
    name,
    family: 'Seller',
    context: '',
    contextTokens,
    category: 'Everyday',
    providers: 1,
    input: 0.1,
    output: 0.2,
    free: false,
    source: MODEL_SOURCE.ANNOUNCED,
  }) satisfies CatalogModel;

void test('a model ID reads as a name and an unknown one stays as published', () => {
  assert.equal(modelTitle('qwen3-0.6b'), 'Qwen3 0.6B');
  assert.equal(modelTitle('qwen3.6-35b-a3b'), 'Qwen3.6 35B A3B');
  assert.equal(modelTitle('Qwen/Qwen3-32B'), 'Qwen3-32B');
  assert.equal(modelTitle('house-blend-7b'), 'house-blend-7b');
});

void test('the menu has one row per model, groups publishers and opens sellers only when there is a choice', () => {
  const current = offer('b', 'llama-3.2-3b', 32_768);
  const groups = menuGroups(
    [
      offer('a', 'qwen3-0.6b', 16_384),
      current,
      offer('c', 'qwen3-0.6b', 32_768),
      offer('d', 'house-blend-7b', 512),
      offer('e', 'qwen3-32b', 40_960),
    ],
    current,
    ['qwen3-32b'],
  );
  assert.deepEqual(
    groups.map((group) => [
      group.name,
      group.publisher,
      group.offers.length,
      group.context,
      group.selected,
      group.choosesSeller,
    ]),
    [
      ['qwen3-0.6b', 'Qwen', 2, '16–32K', false, true],
      ['qwen3-32b', 'Qwen', 1, '40K', false, true],
      ['llama-3.2-3b', 'Llama', 1, '32K', true, false],
      ['house-blend-7b', 'Other', 1, '512', false, false],
    ],
  );
});
