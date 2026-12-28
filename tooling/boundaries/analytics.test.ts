import assert from 'node:assert/strict';
import test from 'node:test';

import { analyze } from './analyze';
import { fixture } from './fixture';

void test('only scoped gateway, reporting and analytics sources can import the independent SDK', async () => {
  await fixture(
    {
      'packages/sdk-analytics/src/a.ts': "import '../../core/src/a.js';",
      'packages/core/src/a.ts': 'export const value=1;',
      'apps/analytics/src/a.ts':
        "import '../../../packages/sdk-analytics/src/a.js';",
      'apps/desktop/src/a.ts':
        "import '../../../packages/sdk-analytics/src/a.js';",
      'apps/gateway/src/edge/a.ts':
        "import '../../../../packages/sdk-analytics/src/a.js';",
      'apps/gateway/src/web/a.ts':
        "import '../../../../packages/sdk-analytics/src/browser.js';",
      'apps/gateway/src/web/unsafe.ts':
        "import '../../../../packages/sdk-analytics/src/a.js';",
      'apps/gateway/src/host/a.ts':
        "import '../../../../packages/sdk-analytics/src/a.js';",
      'packages/sdk-analytics/src/browser.ts': 'export const hello=1;',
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
        [
          'apps/desktop/src/a.ts',
          'apps/gateway/src/host/a.ts',
          'apps/gateway/src/web/unsafe.ts',
          'packages/sdk-analytics/src/a.ts',
        ],
      );
    },
  );
});
