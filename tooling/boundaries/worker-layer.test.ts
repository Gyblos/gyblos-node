import assert from 'node:assert/strict';
import test from 'node:test';

import { analyze } from './analyze';
import { fixture, hasRule } from './fixture';

void test('the worker support package is imported only by the Worker apps and imports no product layer', async () => {
  await fixture(
    {
      'packages/worker/src/a.ts':
        "import '../../runtime/src/a.js'; export const value = 1;",
      'packages/worker/src/b.ts': "import '../../node/src/a.js';",
      'packages/runtime/src/a.ts': 'export const value = 1;',
      'packages/node/src/a.ts': "import '../../worker/src/a.js';",
      'apps/discovery-index/src/a.ts':
        "import '../../../packages/worker/src/a.js';",
      'apps/metrics-collector/src/a.ts':
        "import '../../../packages/worker/src/a.js';",
      'apps/node/src/a.ts': "import '../../../packages/worker/src/a.js';",
    },
    async (files, root) => {
      const result = await analyze(files, root);
      hasRule(result, 'worker-is-independent');
      assert.deepEqual(
        result.entries
          .filter((entry) => entry.rule === 'only-apps-import-the-worker')
          .map((entry) => entry.source)
          .sort(),
        ['apps/node/src/a.ts', 'packages/node/src/a.ts'],
      );
    },
  );
});
