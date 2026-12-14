import assert from 'node:assert/strict';
import test from 'node:test';

import { moduleGraph } from './analyze';
import { fixture } from './fixture';
import {
  assertingSources,
  declaredEntrypoints,
  gateViolations,
  isProductSource,
  missingEntrypoints,
  nextConventionEntrypoints,
  parseManifest,
  rootOf,
  scriptEntrypoints,
  unreachableModules,
} from './reachability';

void test('module roots follow the product, test, lab and tooling split', () => {
  assert.equal(rootOf('packages/node/src/run.ts'), 'product');
  assert.equal(rootOf('apps/desktop/src/main.ts'), 'product');
  assert.equal(rootOf('tests/a.test.ts'), 'tests');
  assert.equal(rootOf('packages/node/test/a.test.ts'), 'tests');
  assert.equal(rootOf('lab/harness/src/a.ts'), 'lab');
  assert.equal(rootOf('tooling/check.ts'), 'tooling');
  assert.equal(rootOf('README.md'), null);
});

void test('only modules unreachable from product entrypoints are reported', () => {
  const modules = [
    {
      source: 'apps/x/src/bin.ts',
      dependencies: ['apps/x/src/used.ts'],
    },
    { source: 'apps/x/src/used.ts', dependencies: ['packages/p/src/lib.ts'] },
    {
      source: 'packages/p/src/lib.ts',
      dependencies: ['packages/p/src/lib.ts'],
    },
    { source: 'packages/p/src/dead.ts', dependencies: [] },
    { source: 'packages/p/src/test-only.ts', dependencies: [] },
    { source: 'packages/p/src/lab-only.ts', dependencies: [] },
    {
      source: 'tests/a.test.ts',
      dependencies: ['packages/p/src/test-only.ts'],
    },
    { source: 'lab/tool/run.ts', dependencies: ['packages/p/src/lab-only.ts'] },
    {
      source: 'tooling/check.ts',
      dependencies: ['packages/p/src/dead.ts', 'tests/a.test.ts'],
    },
  ];
  assert.deepEqual(unreachableModules(modules, ['apps/x/src/bin.ts']), [
    { source: 'packages/p/src/dead.ts', roots: ['tooling'] },
    { source: 'packages/p/src/lab-only.ts', roots: ['lab'] },
    { source: 'packages/p/src/test-only.ts', roots: ['tests', 'tooling'] },
  ]);
});

void test('a product module reachable through another product module is not reported', () => {
  const modules = [
    { source: 'apps/x/src/bin.ts', dependencies: ['apps/x/src/a.ts'] },
    { source: 'apps/x/src/a.ts', dependencies: ['apps/x/src/b.ts'] },
    { source: 'apps/x/src/b.ts', dependencies: [] },
    { source: 'lab/entry.ts', dependencies: ['packages/p/src/only-lab.ts'] },
    { source: 'packages/p/src/only-lab.ts', dependencies: [] },
  ];
  assert.deepEqual(unreachableModules(modules, ['apps/x/src/bin.ts']), [
    { source: 'packages/p/src/only-lab.ts', roots: ['lab'] },
  ]);
});

void test('a module reached by product and a non-product root is not reported', () => {
  const modules = [
    { source: 'apps/x/src/bin.ts', dependencies: ['packages/p/src/shared.ts'] },
    { source: 'packages/p/src/shared.ts', dependencies: [] },
    { source: 'tests/a.test.ts', dependencies: ['packages/p/src/shared.ts'] },
  ];
  assert.deepEqual(unreachableModules(modules, ['apps/x/src/bin.ts']), []);
});

void test('application directories supply product entrypoints', () => {
  const modules = [
    {
      source: 'apps/explorer/app/page.tsx',
      dependencies: ['apps/explorer/lib/view.ts'],
    },
    { source: 'apps/explorer/lib/view.ts', dependencies: [] },
    { source: 'apps/explorer/lib/orphan.ts', dependencies: [] },
    {
      source: 'tests/render.test.ts',
      dependencies: ['apps/explorer/lib/orphan.ts'],
    },
  ];
  assert.deepEqual(unreachableModules(modules), [
    { source: 'apps/explorer/lib/orphan.ts', roots: ['tests'] },
  ]);
});

void test('package scripts declare entrypoints relative to their manifest', () => {
  assert.deepEqual(
    scriptEntrypoints(
      {
        build: 'tsx scripts/build.ts',
        package: 'tsx scripts/package.ts --target darwin-arm64',
        start: 'electron dist/main.cjs',
        db: 'node --import tsx ../../tooling/d1-migrations.ts generate .',
        test: 'node --import tsx --test test/*.test.ts',
      },
      'apps/desktop',
    ),
    [
      'apps/desktop/scripts/build.ts',
      'apps/desktop/scripts/package.ts',
      'tooling/d1-migrations.ts',
    ],
  );
  assert.deepEqual(
    scriptEntrypoints({ gyblos: 'node --import tsx apps/node/src/bin.ts' }, ''),
    ['apps/node/src/bin.ts'],
  );
});

void test('a tooling or root config file is not a product entrypoint', () => {
  const modules = [
    { source: 'eslint.config.ts', dependencies: ['packages/p/src/hidden.ts'] },
    {
      source: 'tooling/local.config.ts',
      dependencies: ['packages/p/src/hidden.ts'],
    },
    { source: 'tools/config.ts', dependencies: ['packages/p/src/hidden.ts'] },
    { source: 'packages/p/src/hidden.ts', dependencies: [] },
    { source: 'tests/a.test.ts', dependencies: ['packages/p/src/hidden.ts'] },
  ];
  assert.deepEqual(unreachableModules(modules), [
    { source: 'packages/p/src/hidden.ts', roots: ['tests', 'tooling'] },
  ]);
});

void test('absolute script entrypoints are dropped', () => {
  assert.deepEqual(
    scriptEntrypoints(
      {
        hostile: 'node /etc/passwd.ts',
        escape: 'node ../../../../etc/passwd.ts',
        keeper: 'node src/real.ts',
      },
      'apps/x',
    ),
    ['apps/x/src/real.ts'],
  );
});

void test('framework config files and application script directories are entrypoints', () => {
  const modules = [
    {
      source: 'apps/explorer/next.config.ts',
      dependencies: ['apps/explorer/lib/config.ts'],
    },
    { source: 'apps/explorer/lib/config.ts', dependencies: [] },
    {
      source: 'apps/desktop/scripts/sign.ts',
      dependencies: ['apps/desktop/scripts/package-signing.ts'],
    },
    { source: 'apps/desktop/scripts/package-signing.ts', dependencies: [] },
  ];
  assert.deepEqual(unreachableModules(modules), []);
});

void test('the checker resolves real imports and reports the dead file', async () => {
  await fixture(
    {
      'apps/x/src/bin.ts':
        "import { used } from './used';\nexport const result = used;\n",
      'apps/x/src/used.ts': 'export const used = 1;\n',
      'apps/x/src/dead.ts': 'export const dead = 1;\n',
      'tests/use.test.ts':
        "import { dead } from '../apps/x/src/dead';\nexport const probe = dead;\n",
    },
    async (files, root) => {
      const graph = await moduleGraph(files, root);
      const modules = graph.modules.map((module) => ({
        source: module.source.replace(`${root}/`, ''),
        dependencies: module.dependencies
          .filter((dependency) => !dependency.couldNotResolve)
          .map((dependency) => dependency.resolved.replace(`${root}/`, '')),
      }));
      assert.deepEqual(unreachableModules(modules, ['apps/x/src/bin.ts']), [
        { source: 'apps/x/src/dead.ts', roots: ['tests'] },
      ]);
    },
  );
});

void test('a package.json command naming a lab script is not a product entrypoint', () => {
  const entrypoints = declaredEntrypoints(
    [
      {
        base: '',
        scripts: {
          fixtures: 'node --import tsx lab/tools/identity-fixtures.ts',
          check: 'node --import tsx tooling/check-boundaries.ts',
          gyblos: 'node --import tsx apps/node/src/bin.ts',
        },
        dependencies: [],
      },
      {
        base: 'apps/desktop',
        scripts: { build: 'tsx scripts/build.ts' },
        dependencies: [],
      },
    ],
    [],
  );
  assert.deepEqual(entrypoints, [
    'apps/desktop/scripts/build.ts',
    'apps/node/src/bin.ts',
  ]);
});

void test('only product paths can be declared as product entrypoints', () => {
  assert.equal(isProductSource('apps/node/src/bin.ts'), true);
  assert.equal(isProductSource('packages/node/src/index.ts'), true);
  assert.equal(isProductSource('lab/tools/identity-fixtures.ts'), false);
  assert.equal(isProductSource('tooling/check-boundaries.ts'), false);
  assert.equal(isProductSource('tests/a.test.ts'), false);
});

void test('a declared entrypoint missing from the graph is reported', () => {
  const modules = [{ source: 'apps/x/src/bin.ts', dependencies: [] }];
  assert.deepEqual(
    missingEntrypoints(modules, ['apps/x/src/bin.ts', 'apps/x/src/gone.ts']),
    ['apps/x/src/gone.ts'],
  );
});

void test('asserting sources name the tests that reach a module', () => {
  const modules = [
    {
      source: 'tests/a.test.ts',
      dependencies: ['packages/p/src/only-test.ts'],
    },
    {
      source: 'tests/b.test.ts',
      dependencies: ['packages/p/src/only-test.ts', 'packages/p/src/other.ts'],
    },
    { source: 'packages/p/src/only-test.ts', dependencies: [] },
    { source: 'packages/p/src/other.ts', dependencies: [] },
    {
      source: 'lab/tool/run.ts',
      dependencies: ['packages/p/src/only-test.ts'],
    },
  ];
  assert.deepEqual(
    assertingSources(modules, 'packages/p/src/only-test.ts', 'tests'),
    ['tests/a.test.ts', 'tests/b.test.ts'],
  );
  assert.deepEqual(
    assertingSources(modules, 'packages/p/src/other.ts', 'tests'),
    ['tests/b.test.ts'],
  );
  assert.deepEqual(
    assertingSources(modules, 'packages/p/src/other.ts', 'lab'),
    [],
  );
});
void test('a manifest without scripts still reports its dependencies', () => {
  assert.deepEqual(
    parseManifest('apps/node/package.json', {
      name: 'node',
      dependencies: { next: '16.5.1', '@gyblos/node': 'workspace:*' },
    }),
    { scripts: {}, dependencies: ['next', '@gyblos/node'] },
  );
  assert.deepEqual(
    parseManifest('package.json', {
      scripts: { gyblos: 'node --import tsx apps/node/src/bin.ts' },
    }),
    {
      scripts: { gyblos: 'node --import tsx apps/node/src/bin.ts' },
      dependencies: [],
    },
  );
  assert.throws(
    () => parseManifest('apps/x/package.json', { dependencies: 'next' }),
    /Invalid manifest dependencies: apps\/x\/package.json/,
  );
  assert.throws(
    () => parseManifest('apps/x/package.json', { scripts: { build: 1 } }),
    /Invalid manifest script: apps\/x\/package.json/,
  );
  assert.throws(
    () => parseManifest('apps/x/package.json', null),
    /Invalid manifest: apps\/x\/package.json/,
  );
});

void test('the gate reports every module no product entrypoint reaches', () => {
  assert.deepEqual(
    gateViolations(
      [
        { source: 'packages/p/src/only-tests.ts', roots: ['tests'] },
        { source: 'packages/p/src/nothing.ts', roots: [] },
      ],
      [],
    ),
    [
      'unreachable from product entrypoints: packages/p/src/nothing.ts',
      'unreachable from product entrypoints: packages/p/src/only-tests.ts (tests)',
    ],
  );
});

void test('a documented exemption clears its module', () => {
  const exemptions = [
    {
      source: 'packages/p/src/kept.ts',
      reason: 'waits on a founder decision',
      date: '2026-12-14',
    },
  ];
  assert.deepEqual(
    gateViolations(
      [{ source: 'packages/p/src/kept.ts', roots: ['tests'] }],
      exemptions,
    ),
    [],
  );
});

void test('stale or undocumented exemptions fail the gate', () => {
  const exemptions = [
    { source: 'packages/p/src/live.ts', reason: 'moved', date: '2026-12-14' },
    { source: 'packages/p/src/blank.ts', reason: '', date: '2026-12-14' },
    { source: 'packages/p/src/dated.ts', reason: 'kept', date: 'later' },
    {
      source: 'packages/p/src/impossible.ts',
      reason: 'kept',
      date: '2026-13-45',
    },
  ];
  assert.deepEqual(
    gateViolations(
      [
        { source: 'packages/p/src/blank.ts', roots: [] },
        { source: 'packages/p/src/dated.ts', roots: [] },
        { source: 'packages/p/src/impossible.ts', roots: [] },
      ],
      exemptions,
    ),
    [
      'exemption needs a reason and a YYYY-MM-DD date: packages/p/src/blank.ts',
      'exemption needs a reason and a YYYY-MM-DD date: packages/p/src/dated.ts',
      'exemption needs a reason and a YYYY-MM-DD date: packages/p/src/impossible.ts',
      'stale exemption: packages/p/src/live.ts',
    ],
  );
});

void test('Next convention files are entrypoints only where Next is a dependency', () => {
  assert.deepEqual(
    nextConventionEntrypoints(
      'apps/explorer',
      ['next', 'react'],
      [
        'apps/explorer/lib/view.ts',
        'apps/explorer/middleware.ts',
        'apps/explorer/next.config.ts',
      ],
    ),
    ['apps/explorer/middleware.ts', 'apps/explorer/next.config.ts'],
  );
  assert.deepEqual(
    nextConventionEntrypoints(
      'apps/node',
      ['@gyblos/node'],
      ['apps/node/middleware.ts'],
    ),
    [],
  );
  assert.deepEqual(
    nextConventionEntrypoints('apps/docs', ['next'], ['apps/docs/lib/view.ts']),
    [],
  );
});

void test('only a Next app middlewares imports count as product reachable', () => {
  const modules = [
    {
      source: 'apps/explorer/middleware.ts',
      dependencies: ['apps/explorer/lib/cookie.ts'],
    },
    { source: 'apps/explorer/lib/cookie.ts', dependencies: [] },
    {
      source: 'apps/node/middleware.ts',
      dependencies: ['packages/p/src/orphan.ts'],
    },
    { source: 'packages/p/src/orphan.ts', dependencies: [] },
  ];
  const entrypoints = declaredEntrypoints(
    [
      { base: 'apps/explorer', scripts: {}, dependencies: ['next'] },
      { base: 'apps/node', scripts: {}, dependencies: ['@gyblos/node'] },
    ],
    ['apps/x/src/bin.ts'],
    modules.map((module) => module.source),
  );
  assert.deepEqual(entrypoints, [
    'apps/explorer/middleware.ts',
    'apps/x/src/bin.ts',
  ]);
  assert.deepEqual(unreachableModules(modules, entrypoints), [
    { source: 'apps/node/middleware.ts', roots: [] },
    { source: 'packages/p/src/orphan.ts', roots: [] },
  ]);
});
