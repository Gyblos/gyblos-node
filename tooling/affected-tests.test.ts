import assert from 'node:assert/strict';
import test from 'node:test';

import {
  harmlessManifestChange,
  selectAffected,
  shardIndexes,
} from './affected-tests';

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
  for (const path of ['packages/core/src/lonely.ts', 'docs/page.md'])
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
  ])
    assert.deepEqual(
      select('tests/other.test.ts', path),
      { tests: 'all', build: true, windows: true },
      path,
    );
});

void test('only scripts and added exports leave a manifest harmless', () => {
  const base = { name: 'a', exports: { '.': './a.ts' }, dependencies: {} };
  const harmless = (next: object) =>
    harmlessManifestChange(JSON.stringify(base), JSON.stringify(next));
  assert.ok(harmless({ ...base, scripts: { x: 'y' } }));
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
