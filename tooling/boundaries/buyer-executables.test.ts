import assert from 'node:assert/strict';
import test from 'node:test';

import { analyze } from './analyze';
import { fixture } from './fixture';

const RULE = 'only-buyer-executables-import-the-buyer-package';
const IMPORT = "import '../../../packages/buyer/src/a.js';";

void test('apps/seller-probe may import the buyer package and any other new app may not', async () => {
  await fixture(
    {
      'packages/buyer/src/a.ts': 'export const value = 1;',
      'apps/seller-probe/src/a.ts': IMPORT,
      'apps/seller-probe-tools/src/a.ts': IMPORT,
      'apps/new-app/src/a.ts': IMPORT,
    },
    async (files, root) => {
      const result = await analyze(files, root);
      const flagged = (source: string) =>
        result.entries.some(
          (entry) => entry.source === source && entry.rule === RULE,
        );
      assert.equal(flagged('apps/seller-probe/src/a.ts'), false);
      assert.equal(flagged('apps/seller-probe-tools/src/a.ts'), true);
      assert.equal(flagged('apps/new-app/src/a.ts'), true);
    },
  );
});
