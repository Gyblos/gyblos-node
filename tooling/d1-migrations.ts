import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { recordMigrationHashes } from './d1-migration-hashes';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const D1_APPS = [
  'apps/analytics',
  'apps/discovery-index',
  'apps/metrics-collector',
  'apps/buyer-auth',
  'apps/free-credits',
  'apps/gateway',
] as const;

const DISCOVERY_0017 = {
  renewals: '0017_catalog_renewals.sql',
  routes: '0017_seller_https_routes.sql',
} as const;

function record(appDir: string) {
  for (const file of recordMigrationHashes(appDir))
    console.log(`Recorded ${file}.`);
}

function generate(appDir: string, drizzleArguments: string[]) {
  const require = createRequire(import.meta.url);
  const bin = join(dirname(require.resolve('drizzle-kit')), 'bin.cjs');
  const result = spawnSync(
    process.execPath,
    [bin, 'generate', ...drizzleArguments],
    { cwd: appDir, stdio: 'inherit' },
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
  record(appDir);
}

function stop(message: string) {
  console.error(`Stop. ${message}`);
  process.exitCode = 1;
}

function preflight(requested: string | undefined) {
  const app = D1_APPS.find((name) => name === requested);
  if (!app) return stop('Choose a D1 application in this repository.');
  let applied: unknown;
  try {
    applied = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    return stop(
      'Provide an ordered JSON array of applied migration filenames.',
    );
  }
  const files = readdirSync(join(ROOT, app, 'migrations'))
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const shared = files.indexOf(DISCOVERY_0017.renewals);
  if (
    app === 'apps/discovery-index' &&
    Array.isArray(applied) &&
    applied[shared] === DISCOVERY_0017.routes
  )
    files.splice(shared, 2, DISCOVERY_0017.routes, DISCOVERY_0017.renewals);
  if (
    !Array.isArray(applied) ||
    applied.some((name: unknown, i) => name !== files[i])
  )
    return stop(
      'The applied names differ from this release. Reconcile the history before upgrading.',
    );
  if (
    app === 'apps/free-credits' &&
    applied.length > 0 &&
    !applied.includes('0002_welcome_expiry.sql')
  )
    return stop(
      'Existing credits databases must already include the welcome expiry migration.',
    );
  if (
    app === 'apps/discovery-index' &&
    applied.length > 0 &&
    !applied.includes('0015_open-registrations.sql')
  )
    return stop(
      'Coordinate the Discovery Worker upgrades through open registrations first.',
    );
  for (const file of files.slice(applied.length)) console.log(file);
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'hashes' && rest.length === 0)
  for (const app of D1_APPS) record(join(ROOT, app));
else if (command === 'generate' && rest[0] !== undefined)
  generate(resolve(rest[0]), rest.slice(1));
else if (command === 'preflight' && rest.length === 1) preflight(rest[0]);
else
  throw new Error(
    'Usage: d1-migrations.ts hashes | generate <app dir> [drizzle-kit options] | preflight <app dir>',
  );
