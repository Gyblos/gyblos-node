import { spawnSync } from 'node:child_process';

const runs = process.argv[2] ?? '1500';
if (!/^[1-9][0-9]*$/.test(runs)) {
  console.error(
    'Usage: pnpm invariants:deep [runs], where runs is a positive integer.',
  );
  process.exitCode = 1;
} else {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--test', 'tests/batch-pool-invariants.test.ts'],
    {
      stdio: 'inherit',
      env: { ...process.env, GYBLOS_INVARIANTS_RUNS: runs },
    },
  );
  process.exitCode = result.status ?? 1;
}
