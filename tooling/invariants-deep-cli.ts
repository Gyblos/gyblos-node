import { spawnSync } from 'node:child_process';

const runs = process.argv[2] ?? '1500';
const result = spawnSync(
  process.execPath,
  ['--import', 'tsx', '--test', 'tests/batch-pool-invariants.test.ts'],
  {
    stdio: 'inherit',
    env: { ...process.env, GYBLOS_INVARIANTS_RUNS: runs },
  },
);
process.exitCode = result.status ?? 1;
