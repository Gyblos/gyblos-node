import assert from 'node:assert/strict';
import test from 'node:test';

import { analyze } from './analyze';
import { fixture } from './fixture';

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
      'apps/buyer-auth/src/a.ts': "import '../../../packages/worker/src/a.js';",
      'apps/free-credits/src/a.ts':
        "import '../../../packages/worker/src/a.js';",
      'apps/desktop/src/a.ts': "import '../../../packages/worker/src/a.js';",
      'apps/explorer/src/a.ts': "import '../../../packages/worker/src/a.js';",
      'apps/node/src/a.ts': "import '../../../packages/worker/src/a.js';",
      'lab/harness/src/a.ts': "import '../../../packages/worker/src/a.js';",
      'tests/a.ts': "import '../packages/worker/src/a.js';",
      'tooling/a.ts': "import '../packages/worker/src/a.js';",
    },
    async (files, root) => {
      const result = await analyze(files, root);
      assert.deepEqual(
        result.entries
          .filter((entry) => entry.rule === 'worker-is-independent')
          .map((entry) => `${entry.source} -> ${entry.target}`)
          .sort(),
        [
          'packages/worker/src/a.ts -> packages/runtime/src/a.ts',
          'packages/worker/src/b.ts -> packages/node/src/a.ts',
        ],
      );
      assert.deepEqual(
        result.entries
          .filter((entry) => entry.rule === 'only-apps-import-the-worker')
          .map((entry) => entry.source)
          .sort(),
        [
          'apps/desktop/src/a.ts',
          'apps/explorer/src/a.ts',
          'apps/node/src/a.ts',
          'lab/harness/src/a.ts',
          'packages/node/src/a.ts',
          'tests/a.ts',
          'tooling/a.ts',
        ],
      );
    },
  );
});
