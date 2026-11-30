import assert from 'node:assert/strict';
import test from 'node:test';

import { contextFilters } from '@gyblos/desktop/context-filters';

void test('context filter options come from the published context sizes, smallest first', () => {
  assert.deepEqual(
    contextFilters([131072, 40960, undefined, 32768, 40960, 262144]),
    [
      { label: 'Any context', tokens: 0 },
      { label: '32K+', tokens: 32000 },
      { label: '40K+', tokens: 40000 },
      { label: '131K+', tokens: 131000 },
      { label: '262K+', tokens: 262000 },
    ],
  );
});

void test('context sizes that round to the same label share one option at the rounded threshold', () => {
  assert.deepEqual(contextFilters([128000, 128500, 1000000, 1500000]), [
    { label: 'Any context', tokens: 0 },
    { label: '128K+', tokens: 128000 },
    { label: '1M+', tokens: 1000000 },
  ]);
});

void test('without published context sizes only the any-context option remains', () => {
  assert.deepEqual(contextFilters([undefined, 0, 999]), [
    { label: 'Any context', tokens: 0 },
  ]);
});
