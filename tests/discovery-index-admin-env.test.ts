import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { SOLANA_NETWORKS } from '@gyblos/config/network';
import {
  wranglerD1,
  wranglerNetwork,
} from '@gyblos/discovery-index/wrangler-d1';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SQL = 'SELECT 1';

function d1Args(
  network?: (typeof SOLANA_NETWORKS)[keyof typeof SOLANA_NETWORKS],
) {
  let seen: readonly string[] = [];
  wranglerD1(
    SQL,
    { target: '--remote', json: false, ...(network ? { network } : {}) },
    (_file, args) => {
      seen = args;
      return '';
    },
  );
  return seen.slice(seen.indexOf('d1'));
}

void test('--env mainnet is taken out of the arguments and selects the mainnet index', () => {
  assert.deepEqual(wranglerNetwork(['--remote', '--env', 'mainnet']), {
    network: SOLANA_NETWORKS.MAINNET,
    args: ['--remote'],
  });
  assert.deepEqual(wranglerNetwork(['--env=mainnet', 'revoke', 'ab']), {
    network: SOLANA_NETWORKS.MAINNET,
    args: ['revoke', 'ab'],
  });
  assert.deepEqual(wranglerNetwork(['invite', '--contact', 'a@b.c']), {
    network: SOLANA_NETWORKS.DEVNET,
    args: ['invite', '--contact', 'a@b.c'],
  });
});

void test('any other --env value is refused', () => {
  for (const argv of [
    ['--env'],
    ['--env', 'devnet'],
    ['--env', 'staging'],
    ['--env='],
    ['--env', 'mainnet', '--env', 'mainnet'],
  ])
    assert.equal(wranglerNetwork(argv), undefined, argv.join(' '));
});

void test('the mainnet index runs D1 commands on its own database and wrangler env', () => {
  assert.deepEqual(d1Args(SOLANA_NETWORKS.MAINNET), [
    'd1',
    'execute',
    'gyblos-discovery-mainnet',
    '--remote',
    '--env',
    SOLANA_NETWORKS.MAINNET,
    '--command',
    SQL,
  ]);
  for (const devnet of [undefined, SOLANA_NETWORKS.DEVNET])
    assert.deepEqual(d1Args(devnet), [
      'd1',
      'execute',
      'gyblos-discovery',
      '--remote',
      '--command',
      SQL,
    ]);
});

function admin(...args: string[]) {
  return spawnSync(
    process.execPath,
    ['--import', 'tsx', 'apps/discovery-index/scripts/admin.ts', ...args],
    { cwd: ROOT, encoding: 'utf8' },
  );
}

void test('pnpm index:invite accepts --env mainnet and refuses another env', () => {
  const accepted = admin(
    'invite',
    '--contact',
    'seller@example.com',
    '--env',
    'mainnet',
    '--dry-run',
  );
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /discovery_invites/);
  const refused = admin(
    'invite',
    '--contact',
    'seller@example.com',
    '--env',
    'staging',
    '--dry-run',
  );
  assert.equal(refused.status, 1);
  assert.doesNotMatch(refused.stdout, /discovery_invites/);
});

void test('the admin scripts never let CLOUDFLARE_ENV pick the wrangler env', (context) => {
  const previous = process.env.CLOUDFLARE_ENV;
  process.env.CLOUDFLARE_ENV = 'mainnet';
  context.after(() => {
    if (previous === undefined)
      Reflect.deleteProperty(process.env, 'CLOUDFLARE_ENV');
    else process.env.CLOUDFLARE_ENV = previous;
  });
  const seen: (NodeJS.ProcessEnv | undefined)[] = [];
  wranglerD1(
    SQL,
    { target: '--remote', json: false },
    (_file, _args, options) => {
      seen.push(options.env);
      return '';
    },
  );
  assert.equal(seen.length, 1);
  assert.ok(seen[0]);
  assert.equal(seen[0].CLOUDFLARE_ENV, undefined);
  assert.equal(seen[0].PATH, process.env.PATH);
});
