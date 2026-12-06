import assert from 'node:assert/strict';
import { globSync } from 'node:fs';
import { test } from 'node:test';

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
