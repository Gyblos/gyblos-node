import assert from 'node:assert/strict';
import test from 'node:test';

import { analyze } from './analyze';
import { fixture } from './fixture';

void test('only the gateway report and analytics receiver can import the independent SDK', async () => {
  await fixture(
    {
      'packages/sdk-analytics/src/a.ts': "import '../../core/src/a.js';",
      'packages/core/src/a.ts': 'export const value=1;',
      'apps/analytics/src/a.ts':
        "import '../../../packages/sdk-analytics/src/a.js';",
      'apps/desktop/src/a.ts':
        "import '../../../packages/sdk-analytics/src/a.js';",
      'apps/gateway/scripts/a.ts':
        "import '../../../packages/sdk-analytics/src/a.js';",
    },
    async (files, root) => {
      const result = await analyze(files, root);
      assert.deepEqual(
        result.entries
          .filter((e) => e.rule.includes('analytics'))
          .map((e) => e.source)
          .sort(),
        ['apps/desktop/src/a.ts', 'packages/sdk-analytics/src/a.ts'],
      );
    },
  );
});
