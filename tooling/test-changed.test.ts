import assert from 'node:assert/strict';
import { test } from 'node:test';

import { areaOf, FALLBACK_SUITES, selectTests } from './test-changed';
import { TEST_SUITES } from './test-suites';

const INVENTORY = [
  'apps/docs/test/theme-script.test.ts',
  'lab/tools/desktop-preview/minimum-layout.test.ts',
  'packages/core/test/policy.test.ts',
  'packages/worker/test/d1.test.ts',
  'packages/worker/test/envelope.test.ts',
  'tests/batch-pool-opening.test.ts',
  'tests/batch-pool-renewal.test.ts',
  'tests/offers.test.ts',
  'tests/other.test.ts',
  'tests/lab/seller-daemon-files.test.ts',
  'tests/relay-config.test.ts',
  'tests/metrics-collector-chain-index.test.ts',
];

void test('selects the same-name test for a package source file', () => {
  const selection = selectTests(['packages/core/src/offers.ts'], INVENTORY);
  assert.deepEqual(selection.changes, [
    { path: 'packages/core/src/offers.ts', tests: ['tests/offers.test.ts'] },
  ]);
  assert.deepEqual(selection.tests, ['tests/offers.test.ts']);
  assert.deepEqual(selection.fallbacks, []);
});

void test('selects a test suffixed with a nested source file name', () => {
  assert.deepEqual(
    selectTests(['packages/node/src/batch-pool/renewal.ts'], INVENTORY).tests,
    ['tests/batch-pool-renewal.test.ts'],
  );
});

void test('selects a same-name test beside the source in a lab tool or app', () => {
  assert.deepEqual(
    selectTests(
      [
        'lab/tools/desktop-preview/minimum-layout.ts',
        'apps/docs/lib/theme-script.ts',
      ],
      INVENTORY,
    ).tests,
    [
      'apps/docs/test/theme-script.test.ts',
      'lab/tools/desktop-preview/minimum-layout.test.ts',
    ],
  );
});

void test('selects the package test directory for a package entry', () => {
  const selection = selectTests(['packages/worker/src/index.ts'], INVENTORY);
  assert.deepEqual(selection.tests, [
    'packages/worker/test/d1.test.ts',
    'packages/worker/test/envelope.test.ts',
  ]);
  assert.deepEqual(selection.fallbacks, []);
});

void test('selects a changed test file itself', () => {
  const selection = selectTests(['tests/offers.test.ts'], INVENTORY);
  assert.deepEqual(selection.tests, ['tests/offers.test.ts']);
  assert.deepEqual(selection.fallbacks, []);
});

void test('reports a fallback suite for every file no test covers', () => {
  const selection = selectTests(
    [
      'packages/node/src/nothing-here.ts',
      'tooling/boundaries/config.ts',
      'AGENTS.md',
      'lab/harness/scripts/batch-channel-check.ts',
      'package.json',
    ],
    INVENTORY,
  );
  assert.deepEqual(selection.tests, []);
  assert.deepEqual(selection.fallbacks, [
    { path: 'AGENTS.md', suite: 'docs' },
    { path: 'lab/harness/scripts/batch-channel-check.ts', suite: 'lab' },
    { path: 'package.json', suite: 'tooling' },
    { path: 'packages/node/src/nothing-here.ts', suite: 'product' },
    { path: 'tooling/boundaries/config.ts', suite: 'tooling' },
  ]);
});

void test('selects each covering test once across several changed files', () => {
  const selection = selectTests(
    [
      'packages/node/src/batch-pool/renewal.ts',
      'packages/node/src/batch-pool/opening.ts',
      'tests/batch-pool-renewal.test.ts',
    ],
    INVENTORY,
  );
  assert.deepEqual(selection.tests, [
    'tests/batch-pool-opening.test.ts',
    'tests/batch-pool-renewal.test.ts',
  ]);
  assert.deepEqual(selection.fallbacks, []);
});

void test('ignores a same-name test in another area', () => {
  assert.deepEqual(selectTests(['tooling/boundaries/config.ts'], INVENTORY), {
    changes: [],
    fallbacks: [{ path: 'tooling/boundaries/config.ts', suite: 'tooling' }],
    tests: [],
  });
});

void test('prefers the package tests of an entry over a same-name test', () => {
  assert.deepEqual(
    selectTests(
      ['packages/metrics-collector/src/index.ts'],
      [
        ...INVENTORY,
        'packages/metrics-collector/test/receipt.test.ts',
        'packages/metrics-collector/test/app.test.ts',
      ],
    ).tests,
    [
      'packages/metrics-collector/test/app.test.ts',
      'packages/metrics-collector/test/receipt.test.ts',
    ],
  );
});

void test('takes the product and lab patterns from the test suite catalog', () => {
  assert.deepEqual(FALLBACK_SUITES.product.patterns, TEST_SUITES.product);
  assert.deepEqual(FALLBACK_SUITES.lab.patterns, TEST_SUITES.lab);
  assert.deepEqual(FALLBACK_SUITES.docs.patterns, ['tests/docs-*.test.ts']);
  assert.ok((FALLBACK_SUITES.shell.scripts ?? []).length > 0);
});

void test('maps a suite for each repository area', () => {
  assert.equal(areaOf('tests/support/fixtures.ts'), 'product');
  assert.equal(areaOf('apps/node/src/bin.ts'), 'product');
  assert.equal(areaOf('tests/lab/seller-daemon-files.test.ts'), 'lab');
  assert.equal(areaOf('lab/harness/scripts/batch-channel-check.ts'), 'lab');

  assert.equal(areaOf('docs/ci-tiers.md'), 'docs');
  assert.equal(areaOf('.github/scripts/ci-changes.sh'), 'shell');
  assert.equal(areaOf('scripts/publish.sh'), 'shell');
  assert.equal(areaOf('install.sh'), 'shell');
  assert.equal(areaOf('.github/workflows/ci.yml'), 'tooling');
  assert.equal(areaOf('.agents/skills/gyblos-pr-workflow/SKILL.md'), 'docs');
  assert.equal(areaOf('apps/docs/content/docs/index.mdx'), 'docs');
});
