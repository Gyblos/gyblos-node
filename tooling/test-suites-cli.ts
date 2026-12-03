import { spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';

import { isTestSuite, suiteArguments } from './test-suites';

const suite = process.argv[2];
if (!isTestSuite(suite)) {
  console.error('Usage: test-suites-cli.ts product|lab|all [file...]');
  process.exitCode = 1;
} else {
  const result = spawnSync(
    process.execPath,
    suiteArguments(suite, process.argv.slice(3), availableParallelism()),
    { stdio: 'inherit' },
  );
  process.exitCode = result.status ?? 1;
}
