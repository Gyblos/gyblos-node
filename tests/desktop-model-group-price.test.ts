import assert from 'node:assert/strict';
import test from 'node:test';

import { groupPrice, pickedPriceKnown } from '@gyblos/desktop/model-price';
import { MODEL_SOURCE } from '@gyblos/desktop/ui-constants';

void test('mixed offer groups disclose paid sellers regardless of announcement order', () => {
  const free = {
    id: 'a',
    name: 'Model',
    free: true,
    input: 0,
    output: 0,
  };
  const paid = { ...free, id: 'b', free: false, input: 1, output: 2 };
  assert.equal(groupPrice([free, paid]), 'Free and paid');
  assert.equal(groupPrice([paid, free]), 'Free and paid');
  assert.equal(groupPrice([free]), 'Free');
});

void test('a picked seller keeps its price while its listing is refreshed', () => {
  const picked = { id: 'offer', source: MODEL_SOURCE.ANNOUNCED };
  assert.equal(pickedPriceKnown(picked, [picked], true), true);
  assert.equal(pickedPriceKnown(picked, [], true), true);
  assert.equal(pickedPriceKnown({ id: 'preview' }, [], true), false);
  assert.equal(pickedPriceKnown({ id: 'preview' }, [], false), true);
});
