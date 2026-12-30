import assert from 'node:assert/strict';
import { globSync } from 'node:fs';
import { test } from 'node:test';

import { shardIndexes } from './affected-tests';
import durations from './ci-shard-durations.json' with { type: 'json' };
import { TEST_SUITES } from './test-suites';

void test('every lab test file has a duration weight', () => {
  const files = TEST_SUITES.lab
    .flatMap((pattern) =>
      globSync(pattern, { exclude: (name) => name === 'node_modules' }),
    )
    .map((file) => file.replaceAll('\\', '/'))
    .sort();
  assert.ok(files.length > 0);
  assert.deepEqual(
    files.filter((file) => !Object.hasOwn(durations, file)),
    [],
  );
});

void test('every recorded duration is a positive integer of nanoseconds', () => {
  const invalid = Object.entries(durations).filter(
    ([, value]) => !Number.isSafeInteger(value) || value <= 0,
  );
  assert.deepEqual(invalid, []);
});

void test('the desktop journeys never share a single lab runner', () => {
  const tests = globSync('tests/lab/desktop-journey*.test.ts').map((file) =>
    file.replaceAll('\\', '/'),
  );
  assert.ok(tests.length > 1);
  const shards = shardIndexes(
    { tests, build: false, windows: false },
    true,
    durations,
  );
  assert.ok(shards.length > 1, `${tests.length} journeys on one runner`);
});
