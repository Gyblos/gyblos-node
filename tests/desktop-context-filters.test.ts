// Guards that the catalog context filter offers only the context sizes sellers publish.
import assert from 'node:assert/strict';
import test from 'node:test';

import { contextFilters } from '@gyblos/desktop/context-filters';

void test('context filter options come from the published context sizes, smallest first', () => {
  assert.deepEqual(
    contextFilters([131072, 40960, undefined, 32768, 40960, 262144]),
    [
      { label: 'Any context', tokens: 0 },
      { label: '32K+', tokens: 32768 },
      { label: '40K+', tokens: 40960 },
      { label: '128K+', tokens: 131072 },
      { label: '256K+', tokens: 262144 },
    ],
  );
});

void test('context sizes that round to the same label share one option at the rounded threshold', () => {
  assert.deepEqual(contextFilters([163840, 164000, 1048576, 1500000]), [
    { label: 'Any context', tokens: 0 },
    { label: '160K+', tokens: 163840 },
    { label: '1M+', tokens: 1048576 },
  ]);
});

void test('without published context sizes only the any-context option remains', () => {
  assert.deepEqual(contextFilters([undefined, 0, 512]), [
    { label: 'Any context', tokens: 0 },
  ]);
});
