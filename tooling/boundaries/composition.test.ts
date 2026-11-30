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
    exports: { '.': './index.ts' },
  }),
  'node_modules/esbuild/index.ts':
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

void test('namespace esbuild imports remain analyzed', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/build.ts':
        "import * as esbuild from 'esbuild'; await esbuild.build({ entryPoints: ['../node/src/buyer-worker.ts'] });",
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
        await assert.rejects(
          analyze(files, root),
          /Cannot statically analyze entry points/,
        );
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
