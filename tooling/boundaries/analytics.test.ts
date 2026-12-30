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

void test('only local CLI and Desktop adapters may consume the data-free client entry', async () => {
  await fixture(
    {
      'packages/sdk-analytics/src/client.ts': 'export const local=1;',
      'packages/sdk-analytics/src/browser.ts': 'export const sender=1;',
      'packages/sdk-analytics/src/index.ts': 'export const server=1;',
      'apps/node/src/buyer-client-analytics.ts':
        "import '../../../packages/buyer/src/a.js';import '../../../packages/sdk-analytics/src/client.js';import '../../../packages/sdk-analytics/src/browser.js';",
      'apps/node/src/client-analytics.ts':
        "import '../../../packages/sdk-analytics/src/client.js';",
      'apps/desktop/src/client-analytics.ts':
        "import '../../../packages/sdk-analytics/src/client.js';import '../../../packages/sdk-analytics/src/index.js';",
      'apps/node/src/other.ts':
        "import '../../../packages/sdk-analytics/src/client.js';",
      'apps/desktop/src/ui/a.ts':
        "import '../../../../packages/sdk-analytics/src/client.js';",
      'packages/buyer/src/a.ts': "import '../../sdk-analytics/src/client.js';",
    },
    async (files, root) => {
      const result = await analyze(files, root);
      assert.deepEqual(
        result.entries
          .filter(
            (e) =>
              e.rule.includes('analytics') ||
              e.rule === 'only-buyer-executables-import-the-buyer-package',
          )
          .map((e) => [e.source, e.rule])
          .sort(),
        [
          ['apps/desktop/src/client-analytics.ts', 'analytics-local-entry'],
          ['apps/desktop/src/ui/a.ts', 'analytics-consumers'],
          ['apps/node/src/buyer-client-analytics.ts', 'analytics-local-entry'],
          ['apps/node/src/client-analytics.ts', 'analytics-consumers'],
          ['apps/node/src/other.ts', 'analytics-consumers'],
          ['packages/buyer/src/a.ts', 'analytics-consumers'],
        ],
      );
    },
  );
});

void test('private reporting and analytics bundles stay independent of chain configuration', async () => {
  await fixture(
    {
      'apps/analytics-admin/src/index.ts':
        "import '../../../packages/config/src/chain.js';",
      'apps/analytics/src/index.ts':
        "import '../../../packages/config/src/chain.js';",
      'packages/config/src/chain.ts': 'export const fixture = true;',
    },
    async (files, root) => {
      const result = await analyze(files, root);
      assert.deepEqual(
        result.entries
          .filter((entry) => entry.rule === 'bundled-apps-skip-config-chain')
          .map((entry) => entry.source)
          .sort(),
        ['apps/analytics-admin/src/index.ts', 'apps/analytics/src/index.ts'],
      );
    },
  );
});
