import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  BASELINE_PATH,
  freezeIssues,
  nodeSourceModules,
  roleModules,
} from './node-kit-freeze';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function fixture(names: readonly string[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-node-kit-'));
  const directory = join(root, 'packages', 'node', 'src');
  await mkdir(directory, { recursive: true });
  for (const name of names)
    await writeFile(join(directory, name), 'export const value = 1;\n');
  return root;
}

void test('a planted role-named module is reported as a new module', async () => {
  const root = await fixture([
    'buyer-planted.ts',
    'seller-planted.ts',
    'kit.ts',
  ]);
  try {
    const current = await nodeSourceModules(root);
    assert.deepEqual(current, [
      'packages/node/src/buyer-planted.ts',
      'packages/node/src/seller-planted.ts',
    ]);
    const issues = freezeIssues(current, []);
    assert.equal(issues.length, 2);
    assert.match(issues[0] ?? '', /buyer-planted\.ts: .*frozen.*until step 6/);
    assert.match(issues[0] ?? '', /packages\/buyer/);
    assert.match(issues[1] ?? '', /seller-planted\.ts: .*frozen.*until step 6/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('a baseline entry that no longer exists asks for its removal', async () => {
  const issues = freezeIssues(
    ['packages/node/src/buyer-live.ts'],
    ['packages/node/src/buyer-live.ts', 'packages/node/src/seller-gone.ts'],
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /seller-gone\.ts: .*remove.*baseline/);
});

void test('only role-named TypeScript modules count', () => {
  assert.deepEqual(
    roleModules([
      'packages/node/src/buyer-a.ts',
      'packages/node/src/seller-b.ts',
      'packages/node/src/seller-buyer-c.ts',
      'packages/node/src/kit.ts',
      'packages/node/src/buyer-d.tsx',
      'packages/node/src/buyer-e.test.ts',
      'packages/buyer/src/buyer-f.ts',
      'apps/node/src/seller-g.ts',
    ]),
    [
      'packages/node/src/buyer-a.ts',
      'packages/node/src/seller-b.ts',
      'packages/node/src/seller-buyer-c.ts',
    ],
  );
});

void test('the bare buyer.ts and seller.ts names are role modules', () => {
  assert.deepEqual(
    roleModules([
      'packages/node/src/buyer.ts',
      'packages/node/src/seller.ts',
      'packages/node/src/buyer-extra.ts',
    ]),
    [
      'packages/node/src/buyer-extra.ts',
      'packages/node/src/buyer.ts',
      'packages/node/src/seller.ts',
    ],
  );
  const issues = freezeIssues(['packages/node/src/buyer.ts'], []);
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /buyer\.ts: .*frozen.*until step 6/);
  assert.match(issues[0] ?? '', /packages\/buyer/);
});

void test('a catalog projection module is buyer-owned and frozen until step 6', () => {
  assert.deepEqual(
    roleModules([
      'packages/node/src/catalog-model.ts',
      'packages/node/src/catalog-model.test.ts',
    ]),
    ['packages/node/src/catalog-model.ts'],
  );
  const issues = freezeIssues(['packages/node/src/catalog-model.ts'], []);
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /catalog-model\.ts: .*frozen.*until step 6/);
  assert.doesNotMatch(issues[0] ?? '', /put buyer code in packages\/buyer/);
  assert.match(
    issues[0] ?? '',
    /the catalog projection stays here until step 6 or 7/,
  );
});

void test('the repository baseline matches the modules on disk', async () => {
  const baseline: unknown = JSON.parse(
    await readFile(join(ROOT, BASELINE_PATH), 'utf8'),
  );
  assert.ok(
    typeof baseline === 'object' &&
      baseline !== null &&
      Array.isArray((baseline as { roleModules?: unknown }).roleModules),
  );
  const recorded = (baseline as { roleModules: string[] }).roleModules;
  assert.deepEqual(freezeIssues(await nodeSourceModules(ROOT), recorded), []);
});

function runCli(root: string) {
  return spawnSync(
    process.execPath,
    ['--import', 'tsx', join(ROOT, 'tooling/node-kit-freeze-cli.ts')],
    {
      cwd: ROOT,
      env: { ...process.env, GYBLOS_NODE_KIT_ROOT: root },
      encoding: 'utf8',
    },
  );
}

void test('the CLI exits 1 on a planted module and names it on stderr', async () => {
  const root = await fixture(['buyer.ts', 'kit.ts']);
  try {
    await mkdir(join(root, 'tooling'), { recursive: true });
    await writeFile(
      join(root, 'tooling/node-kit-baseline.json'),
      JSON.stringify({ roleModules: [] }),
    );
    const result = runCli(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /buyer\.ts: .*frozen.*until step 6/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('the CLI exits 0 when the tree matches the baseline', async () => {
  const root = await fixture(['buyer-live.ts', 'seller.ts', 'kit.ts']);
  try {
    await mkdir(join(root, 'tooling'), { recursive: true });
    await writeFile(
      join(root, 'tooling/node-kit-baseline.json'),
      JSON.stringify({
        roleModules: [
          'packages/node/src/buyer-live.ts',
          'packages/node/src/seller.ts',
        ],
      }),
    );
    const result = runCli(root);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /2 role modules recorded; OK\./);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
