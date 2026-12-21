// Owns synthetic architectural policy regressions, separate from product tests.
// It must never execute product modules or initialize an endpoint.
import assert from 'node:assert/strict';
import { mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { analyze, validateEntries } from './analyze';
import { layerOf } from './config';
import { fixture, hasRule } from './fixture';
import { parseGraph } from './graph';

void test('current and future names map to the intended layers', () => {
  const examples = {
    'packages/core/src/a.ts': 'core',
    'packages/transport-iroh/src/a.ts': 'adapter',
    'packages/payments-x402/src/a.ts': 'adapter',
    'packages/engine-openai/src/a.ts': 'adapter',
    'packages/discovery-http/src/a.ts': 'adapter',
    'packages/identity/src/a.ts': 'adapter',
    'packages/telemetry-file/src/a.ts': 'adapter',
    'packages/telemetry-otel/src/a.ts': 'adapter',
    'packages/payments-stripe/src/a.ts': 'adapter',
    'packages/x402-upto-metered/src/a.ts': 'standalone',
    'packages/x402-upto-metered/test/a.test.ts': 'standalone',
    'packages/protocol/src/a.ts': 'protocol',
    'packages/node/src/a.ts': 'node',
    'packages/buyer/src/a.ts': 'buyer',
    'packages/config/src/a.ts': 'config',
    'packages/runtime/src/a.ts': 'runtime',
    'packages/worker/src/a.ts': 'worker',
    'lab/harness/src/a.ts': 'lab',
    'lab/tools/nat-regression.mjs': 'lab',
    'tooling/test.mjs': 'verification',
    'tooling/check-boundaries.ts': 'verification',
    'tests/synthetic.test.ts': 'verification',
    'apps/buyer/src/a.ts': 'apps',
    'apps/desktop/src/a.ts': 'apps',
  };
  for (const [name, layer] of Object.entries(examples))
    assert.equal(layerOf(name), layer);
  for (const retired of ['inference-ollama', 'transport', 'unmapped'])
    assert.equal(layerOf(`packages/${retired}/src/a.ts`), null);
});

void test('upper layers may use lower layers, own-package modules and shared support', async () => {
  await fixture(
    {
      'packages/protocol/src/a.ts': 'export const value = 1;',
      'packages/config/src/a.ts': 'export const value = 1;',
      'packages/runtime/src/a.ts': "export * from '../../config/src/a.js';",
      'packages/core/src/a.ts':
        "import '../../protocol/src/a.js'; import '../../config/src/a.js'; import '../../runtime/src/a.js'; export interface Port {}",
      'packages/engine-ollama/src/a.ts':
        "import '../../core/src/a.js'; export interface Engine {}",
      'packages/node/src/a.ts':
        "import '../../engine-ollama/src/a.js'; export const value = 1;",
      'apps/node/src/a.ts':
        "import '../../../packages/node/src/a.js'; import '../../../packages/core/src/a.js';",
      'lab/harness/a.ts': "import '../../apps/node/src/a.js';",
      'tests/a.ts': "import '../lab/harness/a.js';",
      'tooling/verify.mjs': "import '../lab/harness/a.js';",
    },
    async (files, root) =>
      assert.deepEqual((await analyze(files, root)).entries, []),
  );
});

void test('core-to-adapter is detected for relative type-only imports', async () => {
  await fixture(
    {
      'packages/core/src/a.ts':
        "import type { Engine } from '../../engine-ollama/src/a'; export type Result = Engine;",
      'packages/engine-ollama/src/a.ts': 'export interface Engine {}',
    },
    async (files, root) =>
      hasRule(await analyze(files, root), 'core-does-not-import-higher-layers'),
  );
});

void test('distinct adapters cannot import each other through reexports', async () => {
  await fixture(
    {
      'packages/engine-ollama/src/a.ts':
        "export * from '../../payments-x402/src/a.js';",
      'packages/payments-x402/src/a.ts': 'export const value = 1;',
    },
    async (files, root) =>
      hasRule(
        await analyze(files, root),
        'adapter-engine-ollama-is-independent',
      ),
  );
});

void test('telemetry adapters cannot import engine adapters', async () => {
  await fixture(
    {
      'packages/telemetry-file/src/a.ts':
        "export * from '../../engine-ollama/src/a';",
      'packages/engine-ollama/src/a.ts': 'export const value = 1;',
    },
    async (files, root) =>
      hasRule(
        await analyze(files, root),
        'adapter-telemetry-file-is-independent',
      ),
  );
});

void test('applications cannot import another app, including literal dynamic imports', async () => {
  await fixture(
    {
      'apps/buyer/src/a.ts':
        "export const load = () => import('../../node/src/a.js');",
      'apps/node/src/a.ts': 'export const value = 1;',
    },
    async (files, root) =>
      hasRule(await analyze(files, root), 'app-buyer-is-independent'),
  );
});

void test('the buyer package imports no app and only the buyer executables import it', async () => {
  await fixture(
    {
      'packages/buyer/src/a.ts': "import '../../../apps/node/src/a.js';",
      'packages/node/src/a.ts': "import '../../buyer/src/a.js';",
      'apps/node/src/a.ts': 'export const value = 1;',
      'apps/desktop/src/a.ts': "import '../../../packages/buyer/src/a.js';",
      'apps/buyer/src/a.ts': "import '../../../packages/buyer/src/a.js';",
      'apps/node/src/buyer-b.ts': "import '../../../packages/buyer/src/a.js';",
      'apps/node/src/daemon.ts': "import '../../../packages/buyer/src/a.js';",
      'apps/seller-probe/src/a.ts':
        "import '../../../packages/buyer/src/a.js';",
      'apps/seller-probe-tools/src/a.ts':
        "import '../../../packages/buyer/src/a.js';",
      'apps/new-app/src/a.ts': "import '../../../packages/buyer/src/a.js';",
    },
    async (files, root) => {
      const result = await analyze(files, root);
      hasRule(result, 'buyer-does-not-import-apps');
      hasRule(result, 'node-does-not-import-apps');
      hasRule(result, 'only-buyer-executables-import-the-buyer-package');
      for (const source of [
        'apps/buyer/src/a.ts',
        'apps/node/src/buyer-b.ts',
        'apps/seller-probe/src/a.ts',
      ])
        assert.equal(
          result.entries.some((entry) => entry.source === source),
          false,
        );
      for (const source of [
        'apps/desktop/src/a.ts',
        'apps/node/src/daemon.ts',
        'apps/seller-probe-tools/src/a.ts',
        'apps/new-app/src/a.ts',
      ])
        assert.ok(
          result.entries.some(
            (entry) =>
              entry.source === source &&
              entry.rule === 'only-buyer-executables-import-the-buyer-package',
          ),
          source,
        );
    },
  );
});

void test('product cannot import lab or experimental tooling', async () => {
  await fixture(
    {
      'apps/buyer/src/a.ts':
        "import '../../../lab/a.js'; import '../../../lab/tools/nat-regression.mjs';",
      'lab/a.ts': 'export const value = 1;',
      'lab/tools/nat-regression.mjs': 'export const value = 1;',
    },
    async (files, root) =>
      assert.equal(
        (await analyze(files, root)).entries.filter(
          (entry) => entry.rule === 'product-does-not-import-lab',
        ).length,
        2,
      ),
  );
});

void test('config and runtime cannot depend on product composition', async () => {
  await fixture(
    {
      'packages/config/src/a.ts': "import '../../runtime/src/b.js';",
      'packages/runtime/src/a.ts': "import '../../core/src/a.js';",
      'packages/runtime/src/b.ts': 'export const value = 1;',
      'packages/core/src/a.ts': 'export const value = 1;',
    },
    async (files, root) => {
      const result = await analyze(files, root);
      hasRule(result, 'config-is-a-leaf');
      hasRule(result, 'runtime-only-uses-config');
    },
  );
});

void test('protocol independence and core filesystem imports are reported', async () => {
  await fixture(
    {
      'packages/protocol/src/a.ts': "import '../../config/src/a.js';",
      'packages/config/src/a.ts': 'export const value = 1;',
      'packages/core/src/a.ts':
        "import { readFile } from 'node:fs/promises'; export { readFile };",
    },
    async (files, root) => {
      const result = await analyze(files, root);
      hasRule(result, 'protocol-is-independent');
      hasRule(result, 'domain-has-no-filesystem');
    },
  );
});

void test('SDK imports remain visible without traversing their implementation', async () => {
  await fixture(
    {
      'packages/core/src/a.ts':
        "import { value } from '@solana/kit'; export { value };",
      'packages/protocol/src/a.ts':
        "import { value } from '@solana/kit'; export { value };",
      'node_modules/@solana/kit/package.json': JSON.stringify({
        name: '@solana/kit',
        version: '1.0.0',
        main: 'dist/index.js',
      }),
      'node_modules/@solana/kit/dist/index.js':
        "import './must-not-be-followed.js'; export const value = 1;",
    },
    async (files, root) => {
      const result = await analyze(files, root);
      hasRule(result, 'domain-has-no-sdk');
      hasRule(result, 'protocol-has-no-sdk');
      assert.ok(
        result.entries.every((entry) => entry.target === '@solana/kit'),
      );
    },
  );
});

void test('the tokenizer SDK is an SDK for the domain layer', async () => {
  await fixture(
    {
      'packages/core/src/a.ts':
        "import { Tokenizer } from '@huggingface/tokenizers'; export { Tokenizer };",
      'node_modules/@huggingface/tokenizers/package.json': JSON.stringify({
        name: '@huggingface/tokenizers',
        version: '1.0.0',
        main: 'dist/index.js',
      }),
      'node_modules/@huggingface/tokenizers/dist/index.js':
        'export class Tokenizer {}',
    },
    async (files, root) =>
      hasRule(await analyze(files, root), 'domain-has-no-sdk'),
  );
});

void test('workspace package exports and relative paths resolve to identical ownership', async () => {
  await fixture(
    {
      'packages/core/src/a.ts':
        "export * from '@gyblos/engine-ollama'; export * from '../../engine-ollama/src/a.js';",
      'packages/engine-ollama/src/a.ts': 'export interface Engine {}',
      'packages/engine-ollama/package.json': JSON.stringify({
        name: '@gyblos/engine-ollama',
        version: '1.0.0',
        exports: './src/a.ts',
      }),
    },
    async (files, root) => {
      await mkdir(join(root, 'node_modules/@gyblos'), { recursive: true });
      await symlink(
        '../../packages/engine-ollama',
        join(root, 'node_modules/@gyblos/engine-ollama'),
      );
      const result = await analyze(files, root);
      hasRule(result, 'core-does-not-import-higher-layers');
      assert.ok(
        result.entries.some(
          (entry) => entry.target === 'packages/engine-ollama/src/a.ts',
        ),
      );
    },
  );
});

void test('unresolved imports, unknown packages and empty scans fail analysis', async () => {
  await fixture(
    { 'packages/core/src/a.ts': "import './missing.js';" },
    async (files, root) => {
      await assert.rejects(analyze(files, root), /Unresolved import/);
      await assert.rejects(analyze([], root), /No source files/);
      await assert.rejects(
        analyze(['packages/unknown/src/a.ts'], root),
        /Unmapped source/,
      );
    },
  );
});

void test('source code is never executed and boundary entries are validated', async () => {
  await fixture(
    {
      'packages/core/src/a.ts':
        "throw new Error('Product code must not execute');",
    },
    async (files, root) => {
      assert.deepEqual((await analyze(files, root)).entries, []);
    },
  );
  const entry = { rule: 'example', source: 'apps/a.ts', target: 'lab/a.ts' };
  assert.throws(() => validateEntries([entry, entry]), /Duplicate/);
  for (const target of [
    '/private/tmp/a',
    '../outside.ts',
    '.local/key.ts',
    'lab/evidence/run.json',
  ])
    assert.throws(() => validateEntries([{ ...entry, target }]), /Invalid/);
  assert.throws(() => validateEntries({}), /Invalid/);
  assert.deepEqual(parseGraph('{"modules":[],"summary":{"violations":[]}}'), {
    modules: [],
    summary: { violations: [] },
  });
  for (const text of [
    '{}',
    '{"modules":[{"source":1,"dependencies":[]}],"summary":{"violations":[]}}',
    '{"modules":[{"source":"a.ts","dependencies":[{}]}],"summary":{"violations":[]}}',
    '{"modules":[],"summary":{"violations":[{}]}}',
  ])
    assert.throws(() => parseGraph(text), /Invalid dependency analysis/);
});

void test('a standalone package imports no workspace, app, lab or verification code', async () => {
  await fixture(
    {
      'packages/x402-upto-metered/src/a.ts':
        "import '../../protocol/src/a.js'; import '../../../apps/node/src/a.js'; import '../../../tests/a.js';",
      'packages/protocol/src/a.ts': 'export const value = 1;',
      'apps/node/src/a.ts': 'export const value = 1;',
      'tests/a.ts': 'export const value = 1;',
    },
    async (files, root) =>
      assert.equal(
        (await analyze(files, root)).entries.filter(
          (entry) =>
            entry.rule === 'standalone-x402-upto-metered-is-independent',
        ).length,
        3,
      ),
  );
});

void test('only payment adapters and verification may import a standalone package', async () => {
  await fixture(
    {
      'packages/x402-upto-metered/src/a.ts': 'export const value = 1;',
      'packages/payments-x402/src/a.ts':
        "import '../../x402-upto-metered/src/a.js';",
      'tests/a.ts': "import '../packages/x402-upto-metered/src/a.js';",
      'packages/node/src/a.ts': "import '../../x402-upto-metered/src/a.js';",
      'packages/core/src/a.ts': "import '../../x402-upto-metered/src/a.js';",
      'packages/engine-ollama/src/a.ts':
        "import '../../x402-upto-metered/src/a.js';",
      'apps/node/src/a.ts':
        "import '../../../packages/x402-upto-metered/src/a.js';",
      'lab/harness/a.ts': "import '../../packages/x402-upto-metered/src/a.js';",
    },
    async (files, root) =>
      assert.deepEqual(
        (await analyze(files, root)).entries
          .filter(
            (entry) =>
              entry.rule ===
              'standalone-x402-upto-metered-is-only-used-by-payments',
          )
          .map((entry) => entry.source)
          .sort(),
        [
          'apps/node/src/a.ts',
          'lab/harness/a.ts',
          'packages/core/src/a.ts',
          'packages/engine-ollama/src/a.ts',
          'packages/node/src/a.ts',
        ],
      ),
  );
});

void test('only config chain facts reach the payment SDK, and bundled apps skip them', async () => {
  await fixture(
    {
      'packages/config/src/chain.ts': "import '../../config/src/network.js';",
      'packages/config/src/network.ts': "import './chain.js';",
      'apps/desktop/src/ui/a.ts':
        "import '../../../../packages/node/src/a.js';",
      'packages/node/src/a.ts': "import '../../config/src/chain.js';",
      'packages/core/src/a.ts': "import '../../config/src/chain.js';",
    },
    async (files, root) => {
      const result = await analyze(files, root);
      hasRule(result, 'chain-sdk-only-in-config-chain');
      hasRule(result, 'bundled-apps-skip-config-chain');
      hasRule(result, 'domain-has-no-sdk');
    },
  );
});
