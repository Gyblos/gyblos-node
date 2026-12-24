import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(
  new URL('../../../tests/support/concurrency-load/runner.ts', import.meta.url),
);

const child = spawn(
  process.execPath,
  ['--import', import.meta.resolve('tsx'), runner, ...process.argv.slice(2)],
  { stdio: 'inherit' },
);
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => child.kill(signal));
child.once('error', () => {
  process.exitCode = 1;
});
child.once('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
