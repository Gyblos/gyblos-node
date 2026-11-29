import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORKERS = ['apps/metrics-collector', 'apps/discovery-index'] as const;

const wrangler = join(
  dirname(createRequire(import.meta.url).resolve('wrangler/package.json')),
  'bin/wrangler.js',
);
const out = mkdtempSync(join(tmpdir(), 'gyblos-workers-'));
try {
  for (const worker of WORKERS) {
    const run = spawnSync(
      process.execPath,
      [wrangler, 'deploy', '--dry-run', '--outdir', join(out, worker)],
      {
        cwd: join(ROOT, worker),
        stdio: 'inherit',
        env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
      },
    );
    if (run.status !== 0) {
      console.error(`${worker}: the Worker does not bundle.`);
      process.exitCode = 1;
    }
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
