import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';

import { parseGrowthArgs } from './args';
import { GROWTH_ERRORS } from './constants';
import { GrowthReportError } from './errors';

void test('no argument targets the remote databases', () => {
  assert.deepEqual(parseGrowthArgs([]), { kind: 'remote' });
});

void test('--local takes the persist directory for the local databases', () => {
  assert.deepEqual(parseGrowthArgs(['--local', '/tmp/persist']), {
    kind: 'local',
    persistTo: '/tmp/persist',
  });
});

void test('any other argument is refused with the usage line', () => {
  for (const argv of [
    ['--remote'],
    ['--local'],
    ['--local', '/a', '--local', '/b'],
    ['extra'],
  ]) {
    assert.throws(
      () => parseGrowthArgs(argv),
      (error: unknown) =>
        error instanceof GrowthReportError &&
        error.message === GROWTH_ERRORS.usage,
      argv.join(' '),
    );
  }
});

void test('a relative --local directory is resolved from the operator working directory', () => {
  assert.deepEqual(parseGrowthArgs(['--local', 'fixtures/persist']), {
    kind: 'local',
    persistTo: resolve('fixtures/persist'),
  });
});
