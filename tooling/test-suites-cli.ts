import { spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';

import { isTestSuite, TEST_SUITES, testConcurrency } from './test-suites';

const suite = process.argv[2];
if (!isTestSuite(suite)) {
  console.error('Usage: test-suites-cli.ts product|lab|all');
  process.exitCode = 1;
} else {
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--test',
      `--test-concurrency=${testConcurrency(availableParallelism())}`,
      ...TEST_SUITES[suite],
    ],
    { stdio: 'inherit' },
  );
  process.exitCode = result.status ?? 1;
}
