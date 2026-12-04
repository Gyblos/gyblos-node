// Verify that historical durations influence scheduling while live discovery owns coverage.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { assignShards } from './ci-shards';

void test('assigns expensive files first and balances historical process duration', () => {
  const files = ['d', 'a', 'c', 'b'];
  const weights = new Map(Object.entries({ a: 10, b: 7, c: 6, d: 1 }));
  assert.deepEqual(assignShards(files, weights, 2), [
    ['a', 'd'],
    ['b', 'c'],
  ]);
});

void test('covers additions, renames and overlapping patterns once and ignores stale history', () => {
  const files = ['new', 'known', 'renamed', 'new', 'fresh'];
  const weights = new Map(Object.entries({ known: 3, deleted: 100 }));
  const groups = assignShards(files, weights, 3);
  assert.deepEqual(groups.flat().sort(), ['fresh', 'known', 'new', 'renamed']);
  assert.deepEqual(assignShards([...files].reverse(), weights, 3), groups);
  assert.ok(groups.every((group) => group.length > 0));
});

void test('new files fill remaining capacity after assigning the measured files', () => {
  const weights = new Map(Object.entries({ a: 7, b: 5, c: 4, d: 2 }));
  const known = [...weights.keys()];
  const measured = assignShards(known, weights, 2);
  const extended = assignShards([...known, 'aa', 'ab', 'ac'], weights, 2);
  assert.deepEqual(
    extended.map((group) => group.filter((file) => weights.has(file))),
    measured,
  );
});

void test('dispatches the heaviest file first inside each shard', () => {
  const files = ['a', 'b', 'c', 'd'];
  const weights = new Map(Object.entries({ a: 1, b: 2, c: 10, d: 9 }));
  assert.deepEqual(assignShards(files, weights, 2), [
    ['c', 'a'],
    ['d', 'b'],
  ]);
});

void test('breaks equal weights by path and weighs an unmeasured file as the median', () => {
  const files = ['b', 'c', 'a', 'd'];
  const weights = new Map(Object.entries({ a: 9, c: 9 }));
  assert.deepEqual(assignShards(files, weights, 1), [['a', 'b', 'c', 'd']]);
});

void test('ordinary PRs omit only the retired buyer crash scenarios before balancing', () => {
  const active = 'tests/lab/batch-recovery-crash.test.ts';
  const historical = [
    'tests/lab/channel-crash-native.test.ts',
    'tests/lab/channel-crash-boundaries.test.ts',
  ];
  const files = [active, ...historical];
  const weights = new Map<string, number>();
  assert.deepEqual(assignShards(files, weights, 2, true).flat(), [active]);
  assert.deepEqual(assignShards(files, weights, 2).flat().sort(), files.sort());
});
