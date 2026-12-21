import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  harmlessManifestChange,
  selectAffected,
  shardIndexes,
} from './affected-tests';
import { isRecord } from './boundaries/graph';

const ROOT = join(import.meta.dirname, '..');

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
    const files = [...block.matchAll(/pnpm ([\w:-]+)/g)].flatMap((match) => {
      const script = isRecord(manifest.scripts)
        ? manifest.scripts[match[1] ?? '']
        : undefined;
      return typeof script === 'string'
        ? [...script.matchAll(/tooling\/[\w-]+\.ts/g)].map(([path]) => path)
        : [];
    });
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

void test('only added exports leave a manifest harmless', () => {
  const base = { name: 'a', exports: { '.': './a.ts' }, dependencies: {} };
  const harmless = (next: object) =>
    harmlessManifestChange(JSON.stringify(base), JSON.stringify(next));
  assert.ok(!harmless({ ...base, scripts: { x: 'y' } }));
  assert.ok(
    harmless({ ...base, exports: { ...base.exports, './b': './b.ts' } }),
  );
  assert.ok(!harmless({ ...base, exports: { '.': './b.ts' } }));
  assert.ok(!harmless({ ...base, dependencies: { zod: '1' } }));
});

void test('shards follow the weight of the selected suite', () => {
  const pick = (tests: string[] | 'all') => ({
    tests,
    build: false,
    windows: false,
  });
  const durations = {
    'tests/lab/a.test.ts': 700e9,
    'tests/lab/b.test.ts': 9e12,
  };
  assert.deepEqual(shardIndexes(pick('all'), true, durations), [1, 2, 3]);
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
    shardIndexes(pick(['tests/lab/a.test.ts']), true, durations),
    [1, 2],
  );
  assert.deepEqual(
    shardIndexes(pick(['tests/lab/b.test.ts']), true, durations),
    [1, 2, 3],
  );
});
