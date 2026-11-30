import assert from 'node:assert/strict';
import test from 'node:test';

import { analyze } from './analyze';
import { sources } from './composition-fixture';
import { fixture } from './fixture';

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

void test('re-exported module factories cannot hide runtime loading', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/module-helper.ts':
        "export { createRequire as makeRequire } from 'node:module';",
      'apps/desktop/scripts/build.ts':
        "import { makeRequire } from './module-helper'; const load = makeRequire(import.meta.url); const { build: makeBuild } = load('esbuild'); await makeBuild({ entryPoints: ['src/main.ts'] });",
      'apps/desktop/src/main.ts': 'export const value = 1;',
    }),
    async (files, root) => {
      await assert.rejects(
        () => analyze(files, root),
        /Cannot statically analyze/,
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
