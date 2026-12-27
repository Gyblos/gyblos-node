import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { selectAffected, shardIndexes } from './affected-tests';
import { isRecord } from './boundaries/graph';

const ROOT = join(import.meta.dirname, '..');
const LAUNCHER = 'tests/support/cli-e2e-process.ts';

const TREE: Record<string, string> = {
  'packages/core/package.json': JSON.stringify({
    name: '@gyblos/core',
    exports: { '.': './src/index.ts', './*': './src/*.ts' },
  }),
  'packages/core/src/index.ts': "export * from './price';",
  'packages/core/src/price.ts': 'export const price = 1;',
  'packages/core/src/lonely.ts': 'export const lonely = 1;',
  'packages/core/migrations/0001.sql': 'select 1;',
  'apps/node/src/cli.ts': "import '@gyblos/core/price';",
  'scripts/install.sh': '. scripts/common.sh',
  'scripts/common.sh': 'true',
  'tests/support/child.ts': "import '../../apps/node/src/cli';",
  'tests/support/spawn.ts': "const CHILD = join(HERE, 'child.ts');",
  'tests/lab/cli.test.ts': "import '../support/spawn';",
  [LAUNCHER]: readFileSync(join(ROOT, LAUNCHER), 'utf8'),
  'tests/lab/launcher.test.ts': "import '../support/cli-e2e-process';",
  'tests/price.test.ts': "import '@gyblos/core';",
  'tests/sql.test.ts': "join(ROOT, 'packages', 'core/migrations');",
  'tests/install.test.ts': "run('scripts/install.sh');",
  'tests/named.test.ts': 'read(`../${app}/worker.jsonc`);',
  'apps/node/worker.jsonc': '{}',
  'tests/prose.test.ts': "globSync('docs/**/*.md');",
  'tests/tree.test.ts': "readdirSync(join(ROOT, 'site'));",
  'docs/page.md': '',
  'docs/deep/new.md': '',
  'site/page.md': '',
  'tooling/npm-packages-cli.ts': '',
  'tests/other.test.ts': '',
};
const files = Object.keys(TREE);
const select = (...changed: string[]) =>
  selectAffected(
    changed,
    [...new Set([...files, ...changed])],
    (path) => TREE[path] ?? '',
  );

void test('a source change selects its importers and the tests that spawn them', () => {
  assert.deepEqual(select('packages/core/src/price.ts'), {
    tests: ['tests/lab/cli.test.ts', 'tests/price.test.ts'],
    build: true,
    windows: true,
  });
});

void test('the CLI launcher follows both children without selecting unrelated helpers', () => {
  for (const child of ['cli-e2e-child.ts', 'cli-e2e-desktop-child.ts'])
    assert.deepEqual(select('tests/support/' + child).tests, [
      'tests/lab/launcher.test.ts',
    ]);
  assert.deepEqual(select('tests/support/other.ts').tests, []);
});

void test('a file nothing uses, or prose, selects no tests', () => {
  for (const path of ['packages/core/src/lonely.ts', 'notes/page.md'])
    assert.deepEqual(select(path), { tests: [], build: false, windows: false });
});

void test('a changed test selects itself', () => {
  assert.deepEqual(select('tests/other.test.ts').tests, [
    'tests/other.test.ts',
  ]);
});

void test('a file read through its directory or a shell script selects its tests', () => {
  assert.deepEqual(select('packages/core/migrations/0001.sql').tests, [
    'tests/sql.test.ts',
  ]);
  assert.deepEqual(select('scripts/common.sh').tests, [
    'tests/install.test.ts',
  ]);
});

void test('a path built from a template selects by its file name', () => {
  assert.deepEqual(select('apps/node/worker.jsonc').tests, [
    'tests/named.test.ts',
  ]);
});

void test('a test that scans a directory is selected for every file in it', () => {
  for (const path of ['docs/page.md', 'docs/deep/new.md'])
    assert.deepEqual(select(path).tests, ['tests/prose.test.ts']);
  assert.deepEqual(select('site/new.md').tests, ['tests/tree.test.ts']);
});

void test('every script the build and windows jobs run selects its job', () => {
  const workflow = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  const manifest: unknown = JSON.parse(
    readFileSync(join(ROOT, 'package.json'), 'utf8'),
  );
  assert.ok(isRecord(manifest) && isRecord(manifest.scripts));
  for (const job of ['build', 'windows'] as const) {
    const block =
      workflow.split(`\n  ${job}:\n`)[1]?.split(/\n {2}[a-z]/)[0] ?? '';
    const files: string[] = [...block.matchAll(/pnpm ([\w:-]+)/g)].flatMap(
      (match) => {
        const script = isRecord(manifest.scripts)
          ? manifest.scripts[match[1] ?? '']
          : undefined;
        return typeof script === 'string'
          ? [...script.matchAll(/tooling\/[\w-]+\.ts/g)].map(([path]) => path)
          : [];
      },
    );
    assert.ok(files.length > 0, `${job} runs no tooling script`);
    for (const path of files)
      assert.ok(
        selectAffected([path], [path], () => '')[job],
        `${job} ${path}`,
      );
  }
});

void test('dependencies, configuration, CI and unknown data run everything', () => {
  for (const path of [
    'pnpm-lock.yaml',
    'packages/core/package.json',
    'tsconfig.json',
    'patches/a.patch',
    '.github/workflows/ci.yml',
    '.github/scripts/ci-changes.sh',
    'tooling/affected-tests.ts',
    'apps/node/unknown.bin',
    'tests/a b.test.ts',
    'packages/z\ntests=x/test/a.test.ts',
  ])
    assert.deepEqual(
      select('tests/other.test.ts', path),
      { tests: 'all', build: true, windows: true },
      path,
    );
});

void test('shards follow the weight of the selected suite', () => {
  const pick = (tests: string[] | 'all') => ({
    tests,
    build: false,
    windows: false,
  });
  const product = Array.from({ length: 10 }, (_, i) => `tests/${i}.test.ts`);
  const lab = Array.from({ length: 18 }, (_, i) => `tests/lab/${i}.test.ts`);
  const durations = Object.fromEntries([
    ...product.map((path) => [path, 120e9]),
    ...lab.map((path) => [path, 600e9]),
    ['tests/lab/slow.test.ts', 9e12],
  ]);
  for (const [prefix, budget] of [
    ['tests/', 120e9],
    ['tests/lab/', 600e9],
  ] as const) {
    const a = `${prefix}first.test.ts`;
    const b = `${prefix}second.test.ts`;
    const weights = { [a]: budget / 2, [b]: budget / 2 };
    const selection = pick([a, b]);
    const isLab = prefix === 'tests/lab/';
    assert.deepEqual(shardIndexes(selection, isLab, weights), [1]);
    weights[b] = budget / 2 + 1e9;
    assert.deepEqual(shardIndexes(selection, isLab, weights), [1, 2]);
  }
  const productIndexes = [1, 2, 3, 4, 5, 6, 7, 8];
  const labIndexes = [...productIndexes, 9, 10, 11, 12, 13, 14, 15, 16];
  for (const selection of [pick('all'), pick([...product, ...lab])]) {
    assert.deepEqual(shardIndexes(selection, true, durations), labIndexes);
    assert.deepEqual(shardIndexes(selection, false, durations), productIndexes);
  }
  assert.deepEqual(shardIndexes(pick([]), true, durations), []);
  assert.deepEqual(
    shardIndexes(pick(['tests/a.test.ts']), true, durations),
    [],
  );
  assert.deepEqual(
    shardIndexes(pick(['tests/a.test.ts']), false, durations),
    [1],
  );
  assert.deepEqual(
    shardIndexes(pick(product.slice(0, 2)), false, durations),
    [1, 2],
  );
  assert.deepEqual(
    shardIndexes(pick(lab.slice(0, 2)), true, durations),
    [1, 2],
  );
  assert.deepEqual(
    shardIndexes(pick(['tests/lab/slow.test.ts']), true, durations),
    [1],
  );
});
