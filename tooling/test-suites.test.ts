import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isTestSuite,
  suiteArguments,
  TEST_SUITES,
  testConcurrency,
} from './test-suites';

void test('test concurrency doubles the available parallelism', () => {
  assert.equal(testConcurrency(1), 4);
  assert.equal(testConcurrency(2), 4);
  assert.equal(testConcurrency(4), 8);
  assert.equal(testConcurrency(8), 16);
});

void test('test concurrency never exceeds the cap', () => {
  assert.equal(testConcurrency(16), 16);
  assert.equal(testConcurrency(64), 16);
});

void test('every suite names its globs', () => {
  assert.deepEqual(TEST_SUITES.product, [
    'tests/*.test.ts',
    'packages/*/test/**/*.test.ts',
  ]);
  assert.deepEqual(TEST_SUITES.lab, ['tests/lab/**/*.test.ts']);
  assert.deepEqual(TEST_SUITES.all, [
    'tests/**/*.test.ts',
    'packages/*/test/**/*.test.ts',
  ]);
});

void test('only the named suites are accepted', () => {
  assert.equal(isTestSuite('lab'), true);
  assert.equal(isTestSuite('nope'), false);
  assert.equal(isTestSuite(undefined), false);
});

void test('suite arguments keep the concurrency flag and any extra files', () => {
  assert.deepEqual(suiteArguments('product', ['tooling/extra.test.ts'], 4), [
    '--import',
    'tsx',
    '--test',
    '--test-concurrency=8',
    'tests/*.test.ts',
    'packages/*/test/**/*.test.ts',
    'tooling/extra.test.ts',
  ]);
});
