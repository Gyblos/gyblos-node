import assert from 'node:assert/strict';
import test from 'node:test';

import { analyze } from './analyze';
import { fixture } from './fixture';

void test('cross-app build entrypoints require the documented desktop buyer exception', async () => {
  await fixture(
    {
      'apps/desktop/scripts/build.ts':
        "await build({ entryPoints: ['./src/main.ts', '../buyer/src/desktop-worker.ts', '../node/src/buyer-worker.ts'] });",
      'apps/desktop/src/main.ts': 'export const value = 1;',
      'apps/buyer/src/desktop-worker.ts': 'export const value = 1;',
      'apps/node/src/buyer-worker.ts': 'export const value = 1;',
    },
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

void test('statically declared entrypoint constants keep the exception narrow', async () => {
  await fixture(
    {
      'apps/desktop/scripts/build.ts':
        "const buyerWorker = '../buyer/src/desktop-worker.ts'; await build({ entryPoints: [buyerWorker, '../node/src/buyer-worker.ts'] });",
      'apps/buyer/src/desktop-worker.ts': 'export const value = 1;',
      'apps/node/src/buyer-worker.ts': 'export const value = 1;',
    },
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

void test('entrypoints that cannot be statically analyzed fail closed', async () => {
  await fixture(
    {
      'apps/desktop/scripts/build.ts':
        'await build({ entryPoints: process.env.ENTRYPOINTS });',
    },
    async (files, root) => {
      await assert.rejects(
        analyze(files, root),
        /Cannot statically analyze entry points/,
      );
    },
  );
});
