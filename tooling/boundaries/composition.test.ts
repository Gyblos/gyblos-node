import assert from 'node:assert/strict';
import { rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { analyze } from './analyze';
import { fixture } from './fixture';

const ESBUILD_FIXTURE = {
  'node_modules/esbuild/package.json': JSON.stringify({
    name: 'esbuild',
    type: 'module',
    exports: { '.': './index.ts', './lib/main.js': './lib/main.js' },
  }),
  'node_modules/esbuild/index.ts':
    'export type BuildOptions = object;\nexport function build() {}\nexport function buildSync() {}\nexport function context() {}',
  'node_modules/esbuild/lib/main.js':
    'export function build() {}\nexport function buildSync() {}\nexport function context() {}',
};

function sources(files: Record<string, string>): Record<string, string> {
  return { ...files, ...ESBUILD_FIXTURE };
}

void test('cross-app build entrypoints require the documented desktop buyer exception', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/build.ts':
        "import { build } from 'esbuild'; await build({ entryPoints: ['src/main.ts', '../buyer/src/desktop-worker.ts', '../node/src/buyer-worker.ts'] });",
      'apps/desktop/src/main.ts': 'export const value = 1;',
      'apps/buyer/src/desktop-worker.ts': 'export const value = 1;',
      'apps/node/src/buyer-worker.ts': 'export const value = 1;',
    }),
    async (files, root) => {
      const result = await analyze(files, root);
      assert.deepEqual(result.entries, [
        {
          rule: 'undocumented-cross-app-entrypoint',
          source: 'apps/desktop/scripts/build.ts',
          target: 'apps/node/src/buyer-worker.ts',
        },
      ]);
    },
  );
});

void test('esbuild input shapes use inputs and never output names', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/build.ts':
        "import { build } from 'esbuild'; await build({ entryPoints: [{ in: '../buyer/src/desktop-worker.ts', out: process.env.BUYER_OUT }, { in: '../node/src/buyer-worker.ts', out: '../buyer/output-name' }] }); await build({ entryPoints: { buyer: '../buyer/src/desktop-worker.ts' } });",
      'apps/buyer/src/desktop-worker.ts': 'export const value = 1;',
      'apps/node/src/buyer-worker.ts': 'export const value = 1;',
    }),
    async (files, root) => {
      const result = await analyze(files, root);
      assert.deepEqual(result.entries, [
        {
          rule: 'undocumented-cross-app-entrypoint',
          source: 'apps/desktop/scripts/build.ts',
          target: 'apps/node/src/buyer-worker.ts',
        },
      ]);
    },
  );
});

void test('objects outside esbuild build calls are not build composition', async () => {
  await fixture(
    sources({
      'apps/desktop/src/state.ts':
        "export default { entryPoints: ['../node/src/buyer-worker.ts'] };",
      'apps/node/src/buyer-worker.ts': 'export const value = 1;',
    }),
    async (files, root) => {
      const result = await analyze(files, root);
      assert.deepEqual(result.entries, []);
    },
  );
});

void test('unrelated build parameters are not build composition', async () => {
  await fixture(
    sources({
      'apps/discovery-index/scripts/wrangler-d1.ts':
        'export function compileSql(build: (database: string) => { getSQL(): string }) { const database = "db"; return build(database).getSQL(); }',
    }),
    async (files, root) => {
      const result = await analyze(files, root);
      assert.deepEqual(result.entries, []);
    },
  );
});

void test('same-app asset entrypoints are validated without source inventory membership', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/build.ts':
        "import { build } from 'esbuild'; await build({ entryPoints: ['src/main.ts', 'src/styles.css'] });",
      'apps/desktop/src/main.ts': 'export const value = 1;',
      'apps/desktop/src/styles.css': 'body { color: black; }',
    }),
    async (files, root) => {
      const result = await analyze(files, root);
      assert.deepEqual(result.entries, []);
    },
  );
});

void test('re-exported esbuild functions cannot hide build composition', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/esbuild-helper.ts':
        "export { build } from 'esbuild';",
      'apps/desktop/scripts/build.ts':
        "import { build } from './esbuild-helper'; await build({ entryPoints: ['../node/src/buyer-worker.ts'] });",
      'apps/node/src/buyer-worker.ts': 'export const value = 1;',
    }),
    async (files, root) => {
      await assert.rejects(
        () => analyze(files, root),
        /Cannot statically analyze entry points/,
      );
    },
  );
});

void test('package helpers cannot hide build composition', async () => {
  await fixture(
    sources({
      'packages/core/build-helper.ts':
        "import { build } from 'esbuild'; export async function compose() { await build({ entryPoints: ['../../apps/node/src/buyer-worker.ts'] }); }",
      'apps/node/src/buyer-worker.ts': 'export const value = 1;',
    }),
    async (files, root) => {
      await assert.rejects(
        () => analyze(files, root),
        /Cannot statically analyze entry points/,
      );
    },
  );
});

void test('namespace esbuild imports fail closed', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/build.ts':
        "import * as esbuild from 'esbuild'; await esbuild.build({ entryPoints: ['../node/src/buyer-worker.ts'] });",
      'apps/node/src/buyer-worker.ts': 'export const value = 1;',
    }),
    async (files, root) => {
      await assert.rejects(
        () => analyze(files, root),
        /Cannot statically analyze/,
      );
    },
  );
});

void test('deep esbuild imports fail closed', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/build.ts':
        "import { build } from 'esbuild/lib/main.js'; await build({ entryPoints: ['../node/src/buyer-worker.ts'] });",
      'apps/node/src/buyer-worker.ts': 'export const value = 1;',
    }),
    async (files, root) => {
      await assert.rejects(
        () => analyze(files, root),
        /Cannot statically analyze/,
      );
    },
  );
});

void test('deep esbuild re-exports fail closed', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/esbuild-helper.ts':
        "export { build } from 'esbuild/lib/main.js';",
      'apps/node/src/buyer-worker.ts': 'export const value = 1;',
    }),
    async (files, root) => {
      await assert.rejects(
        () => analyze(files, root),
        /Cannot statically analyze/,
      );
    },
  );
});

void test('namespace default interop objects fail closed', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/build.ts':
        "import * as esbuild from 'esbuild'; await esbuild.default.build({ entryPoints: ['../node/src/buyer-worker.ts'] });",
      'apps/node/src/buyer-worker.ts': 'export const value = 1;',
    }),
    async (files, root) => {
      await assert.rejects(
        () => analyze(files, root),
        /Cannot statically analyze/,
      );
    },
  );
});

void test('type-only esbuild re-exports are runtime-erased', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/build.ts':
        "import { build } from 'esbuild'; export type { BuildOptions } from 'esbuild'; await build({ entryPoints: ['src/main.ts'] });",
      'apps/desktop/src/main.ts': 'export const value = 1;',
    }),
    async (files, root) => {
      const result = await analyze(files, root);
      assert.deepEqual(result.entries, []);
    },
  );
});

void test('imported esbuild aliases remain analyzed', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/build.ts':
        "import { build as makeBuild } from 'esbuild'; await makeBuild({ entryPoints: ['../node/src/buyer-worker.ts'] });",
      'apps/node/src/buyer-worker.ts': 'export const value = 1;',
    }),
    async (files, root) => {
      const result = await analyze(files, root);
      assert.deepEqual(result.entries, [
        {
          rule: 'undocumented-cross-app-entrypoint',
          source: 'apps/desktop/scripts/build.ts',
          target: 'apps/node/src/buyer-worker.ts',
        },
      ]);
    },
  );
});

void test('rootward traversal without a leading dot is still cross-app composition', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/build.ts':
        "import { build } from 'esbuild'; await build({ entryPoints: ['x/../../node/src/buyer-worker.ts'] });",
      'apps/node/src/buyer-worker.ts': 'export const value = 1;',
    }),
    async (files, root) => {
      const result = await analyze(files, root);
      assert.deepEqual(result.entries, [
        {
          rule: 'undocumented-cross-app-entrypoint',
          source: 'apps/desktop/scripts/build.ts',
          target: 'apps/node/src/buyer-worker.ts',
        },
      ]);
    },
  );
});

const FAIL_CLOSED = [
  [
    'mutated or indirect entrypoint arrays',
    "import { build } from 'esbuild'; const entries = ['src/main.ts']; entries.push('../node/src/buyer-worker.ts'); await build({ entryPoints: entries });",
  ],
  [
    'indirect build options',
    "import { build } from 'esbuild'; const options = { entryPoints: ['src/main.ts'] }; await build(options);",
  ],
  [
    'computed build option names',
    "import { build } from 'esbuild'; await build({ ['entry' + 'Points']: ['src/main.ts'] });",
  ],
  [
    'a configurable working directory',
    "import { build } from 'esbuild'; await build({ absWorkingDir: '/repo', entryPoints: ['src/main.ts'] });",
  ],
  [
    'Windows path separators',
    "import { build } from 'esbuild'; await build({ entryPoints: ['..\\\\node\\\\src\\\\buyer-worker.ts'] });",
  ],
  [
    'absolute paths',
    "import { build } from 'esbuild'; await build({ entryPoints: ['/repo/apps/node/src/buyer-worker.ts'] });",
  ],
  [
    'dynamic entrypoint values',
    "import { build } from 'esbuild'; await build({ entryPoints: process.env.ENTRYPOINTS });",
  ],
  [
    'rebound esbuild functions',
    "import { build } from 'esbuild'; const makeBuild = build; await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'dynamic esbuild imports',
    "const { build: makeBuild } = await import('esbuild'); await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'indirect dynamic module names',
    "const name = 'esbuild'; const { build: makeBuild } = await import(name); await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'createRequire module loaders',
    "import { createRequire } from 'node:module'; const load = createRequire(import.meta.url); const { build: makeBuild } = load('esbuild'); await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'destructured runtime module factories',
    "const { createRequire: cr } = await import('node:module'); const load = cr(import.meta.url); const { build: makeBuild } = load('esbuild'); await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'rebound module factory functions',
    "import { createRequire } from 'node:module'; const factory = createRequire; const load = factory(import.meta.url); const { build: makeBuild } = load('esbuild'); await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'working-directory mutation',
    "import { build } from 'esbuild'; process.chdir('../..'); await build({ entryPoints: ['apps/node/src/buyer-worker.ts'] });",
  ],
  [
    'namespace module factories',
    "import * as module from 'node:module'; const { createRequire: cr } = module; const load = cr(import.meta.url); const { build: makeBuild } = load('esbuild'); await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'assigned module loaders',
    "import { createRequire } from 'node:module'; let load; load = createRequire(import.meta.url); const { build: makeBuild } = load('esbuild'); await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'aliased working-directory mutation',
    "import { build } from 'esbuild'; const cd = process.chdir; cd('../..'); await build({ entryPoints: ['apps/node/src/buyer-worker.ts'] });",
  ],
  [
    'builtin module factory access',
    "const { createRequire: cr } = process.getBuiltinModule('node:module'); const load = cr(import.meta.url); const { build: makeBuild } = load('esbuild'); await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'injected input files',
    "import { build } from 'esbuild'; await build({ entryPoints: ['src/main.ts'], inject: ['../buyer/src/desktop-worker.ts'] });",
  ],
  [
    'stdin inputs',
    "import { build } from 'esbuild'; await build({ stdin: { contents: \"import '../buyer/src/desktop-worker.ts';\", resolveDir: 'src' } });",
  ],
  [
    'alias path remapping',
    "import { build } from 'esbuild'; await build({ entryPoints: ['src/main.ts'], alias: { benign: '../buyer/src/desktop-worker.ts' } });",
  ],
  [
    'plugin resolution hooks',
    "import { build } from 'esbuild'; await build({ entryPoints: ['src/main.ts'], plugins: [{ name: 'x', setup(api) { api.onLoad({ filter: /x/ }, () => ({ contents: \"import '../buyer/src/desktop-worker.ts';\" })); } }] });",
  ],
] as const;

for (const [name, source] of FAIL_CLOSED)
  void test(`${name} fail closed`, async () => {
    await fixture(
      sources({
        'apps/desktop/scripts/build.ts': source,
        'apps/desktop/src/main.ts': 'export const value = 1;',
        'apps/node/src/buyer-worker.ts': 'export const value = 1;',
      }),
      async (files, root) => {
        await assert.rejects(analyze(files, root), /Cannot statically analyze/);
      },
    );
  });

void test('directory entrypoint targets fail validation', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/build.ts':
        "import { build } from 'esbuild'; await build({ entryPoints: ['../node'] });",
      'apps/node/index.ts': 'export const value = 1;',
    }),
    async (files, root) => {
      await assert.rejects(
        analyze(files, root),
        /Cannot validate entry points/,
      );
    },
  );
});

void test('missing entrypoint targets fail validation', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/build.ts':
        "import { build } from 'esbuild'; await build({ entryPoints: ['src/missing.ts'] });",
    }),
    async (files, root) => {
      await assert.rejects(
        analyze(files, root),
        /Cannot validate entry points/,
      );
    },
  );
});

void test(
  'symlinked entrypoint targets fail validation',
  { skip: process.platform === 'win32' },
  async () => {
    await fixture(
      sources({
        'apps/desktop/scripts/build.ts':
          "import { build } from 'esbuild'; await build({ entryPoints: ['../buyer/src/desktop-worker.ts'] });",
        'apps/buyer/src/desktop-worker.ts': 'export const value = 1;',
      }),
      async (files, root) => {
        const target = join(root, 'apps/buyer/src/desktop-worker.ts');
        await rm(target);
        await symlink('../../../node/src/buyer-worker.ts', target);
        await assert.rejects(
          analyze(files, root),
          /Cannot validate entry points|Unsafe source path/,
        );
      },
    );
  },
);
