import assert from 'node:assert/strict';
import test from 'node:test';

import { analyze } from './analyze';
import { fixture } from './fixture';

void test('packages/node role modules cannot import the other role', async () => {
  await fixture(
    {
      'packages/node/src/seller-a.ts':
        "import { value } from './buyer-b.js'; export const run = value;",
      'packages/node/src/buyer-b.ts': 'export const value = 1;',
      'packages/node/src/buyer-c.ts':
        "import type { Shape } from './seller-d.js'; export type Extended = Shape;",
      'packages/node/src/seller-d.ts': 'export interface Shape {}',
      'packages/node/src/buyer-e.ts': "export * from './seller-f.js';",
      'packages/node/src/seller-f.ts': 'export const other = 2;',
      'packages/node/src/seller.ts':
        "import { value } from './buyer-b.js'; export const whole = value;",
      'packages/node/src/chain-payments.ts':
        "import { other } from './seller-f.js'; export const shared = other;",
    },
    async (files, root) => {
      const result = await analyze(files, root);
      assert.deepEqual(
        result.entries
          .map((entry) => `${entry.rule} ${entry.source} ${entry.target}`)
          .sort(),
        [
          'buyer-modules-do-not-import-seller-modules packages/node/src/buyer-c.ts packages/node/src/seller-d.ts',
          'buyer-modules-do-not-import-seller-modules packages/node/src/buyer-e.ts packages/node/src/seller-f.ts',
          'seller-modules-do-not-import-buyer-modules packages/node/src/seller-a.ts packages/node/src/buyer-b.ts',
          'seller-modules-do-not-import-buyer-modules packages/node/src/seller.ts packages/node/src/buyer-b.ts',
        ].sort(),
      );
    },
  );
});
