import assert from 'node:assert/strict';
import test from 'node:test';

import { analyze } from './analyze';
import { fixture } from './fixture';

void test('only the buyer host can import the buyer, only the edge can import Worker support', async () => {
  const names = ['edge', 'host', 'web'];
  const body =
    "import '../../../../packages/buyer/src/a.js'; import '../../../../packages/worker/src/a.js';";
  await fixture(
    {
      'packages/buyer/src/a.ts': 'export const value = 1;',
      'packages/worker/src/a.ts': 'export const value = 1;',
      ...Object.fromEntries(
        names.map((name) => ['apps/gateway/src/' + name + '/a.ts', body]),
      ),
    },
    async (files, root) => {
      const result = await analyze(files, root);
      const violations = (rule: string) =>
        result.entries
          .filter((e) => e.rule === rule)
          .map((e) => e.source)
          .sort();
      assert.deepEqual(
        violations('only-buyer-executables-import-the-buyer-package'),
        ['apps/gateway/src/edge/a.ts', 'apps/gateway/src/web/a.ts'],
      );
      assert.deepEqual(violations('only-apps-import-the-worker'), [
        'apps/gateway/src/host/a.ts',
        'apps/gateway/src/web/a.ts',
      ]);
    },
  );
});

void test('only the native gateway host may compose the merchant runtimes', async () => {
  const file = (area: string) => 'apps/gateway/src/' + area + '/a.ts';
  const link = "import '../merchant/a.js';";
  await fixture(
    {
      [file('merchant')]: 'export const value = 1;',
      [file('host')]: link,
      [file('web')]: link,
      [file('edge')]: link,
      'apps/gateway/src/common.ts': "import './merchant/a.js';",
    },
    async (files, root) => {
      const result = await analyze(files, root);
      assert.deepEqual(
        result.entries
          .filter((row) => row.rule === 'gateway-isolate-merchant')
          .map((row) => row.source)
          .sort(),
        ['apps/gateway/src/common.ts', file('edge'), file('web')],
      );
    },
  );
});

void test('the console, connector and Worker share contracts without importing each other', async () => {
  const file = (area: string) => 'apps/gateway/src/' + area + '/a.ts';
  await fixture(
    {
      [file('web')]: "import '../host/a.js'; import '../edge/a.js';",
      [file('host')]: "import '../web/a.js'; import '../edge/a.js';",
      [file('edge')]: "import '../host/a.js'; import '../web/a.js';",
      'apps/gateway/src/common.ts': "import './edge/a.js';",
    },
    async (files, root) => {
      const result = await analyze(files, root);
      const crossings = result.entries.filter((item) =>
        item.rule.startsWith('gateway-isolate-'),
      );
      assert.equal(crossings.length, 7);
    },
  );
});
