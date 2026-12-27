import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import { REPOSITORY_ROOT } from './support/node-config-fixtures';

const LIMIT_MS = 10_000;
const POSIX = { skip: process.platform === 'win32' };

function run(scenario: string) {
  const { status, signal, stdout, stderr } = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'tests/support/hold-child.ts', scenario],
    {
      cwd: REPOSITORY_ROOT,
      encoding: 'utf8',
      timeout: LIMIT_MS,
      killSignal: 'SIGKILL',
    },
  );
  assert.equal(stderr, '');
  return { status, signal, stdout };
}

void test(
  'a stop signal that arrives as the hold ends still stops the process',
  POSIX,
  () => {
    assert.deepEqual(run('immediate'), {
      status: null,
      signal: 'SIGINT',
      stdout: '',
    });
  },
);

void test(
  'the first of two holds to end does not let a stop signal through',
  POSIX,
  () => {
    assert.deepEqual(run('nested'), {
      status: null,
      signal: 'SIGINT',
      stdout: 'second hold finished\n',
    });
  },
);

void test(
  'a stop signal with no hold active stops the process at once',
  POSIX,
  () => {
    assert.deepEqual(run('idle'), {
      status: null,
      signal: 'SIGINT',
      stdout: 'released\n',
    });
  },
);

for (const [title, scenario] of [
  ['installed before the signal', 'handlerBeforeSignal'],
  ['installed after the signal', 'handlerAfterSignal'],
] as const)
  void test(`a stop handler ${title} hears one held signal once`, POSIX, () => {
    assert.deepEqual(run(scenario), {
      status: 0,
      signal: null,
      stdout: 'stopped once\n',
    });
  });
