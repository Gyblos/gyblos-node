import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORKERS = [
  { dir: 'apps/metrics-collector', env: '' },
  { dir: 'apps/metrics-collector', env: 'mainnet' },
  { dir: 'apps/discovery-index', env: '' },
  { dir: 'apps/discovery-index', env: 'mainnet' },
  { dir: 'apps/analytics', env: '' },
  { dir: 'apps/analytics-admin', env: '' },
  { dir: 'apps/buyer-auth', env: '' },
  { dir: 'apps/gateway', env: '' },
  { dir: 'apps/free-credits', env: '' },
  { dir: 'apps/free-credits', env: 'mainnet' },
  { dir: 'apps/rpc-proxy', env: '' },
] as const;

const CLOUDFLARE_CREDENTIALS = [
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_API_KEY',
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_EMAIL',
] as const;

function withoutCloudflareCredentials(env: NodeJS.ProcessEnv) {
  const kept = { ...env };
  for (const name of CLOUDFLARE_CREDENTIALS) Reflect.deleteProperty(kept, name);
  return kept;
}

const wrangler = join(
  dirname(createRequire(import.meta.url).resolve('wrangler/package.json')),
  'bin/wrangler.js',
);
const out = mkdtempSync(join(tmpdir(), 'gyblos-workers-'));
const noEnv = join(out, 'none.env');
try {
  writeFileSync(noEnv, '');
  for (const { dir, env } of WORKERS) {
    const run = spawnSync(
      process.execPath,
      [
        wrangler,
        'deploy',
        '--dry-run',
        '--outdir',
        join(out, dir, env),
        '--env-file',
        noEnv,
        `--env=${env}`,
      ],
      {
        cwd: join(ROOT, dir),
        stdio: 'inherit',
        env: {
          ...withoutCloudflareCredentials(process.env),
          WRANGLER_SEND_METRICS: 'false',
          WRANGLER_WRITE_LOGS: 'false',
          XDG_CONFIG_HOME: join(out, 'config'),
          HOME: join(out, 'home'),
          USERPROFILE: join(out, 'home'),
        },
      },
    );
    if (run.status !== 0) {
      console.error(
        `${env ? `${dir} --env ${env}` : dir}: the Worker does not bundle.`,
      );
      process.exitCode = 1;
    }
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
