import assert from 'node:assert/strict';
import test from 'node:test';

import {
  declaredEntrypoints,
  gateViolations,
  nextConventionEntrypoints,
  parseManifest,
  unreachableModules,
} from './reachability';

void test('a manifest without scripts still reports its dependencies', () => {
  assert.deepEqual(
    parseManifest('apps/node/package.json', {
      name: 'node',
      dependencies: { next: '16.5.1', '@gyblos/node': 'workspace:*' },
    }),
    { scripts: {}, dependencies: ['next', '@gyblos/node'] },
  );
  assert.deepEqual(
    parseManifest('package.json', {
      scripts: { gyblos: 'node --import tsx apps/node/src/bin.ts' },
    }),
    {
      scripts: { gyblos: 'node --import tsx apps/node/src/bin.ts' },
      dependencies: [],
    },
  );
  assert.throws(
    () => parseManifest('apps/x/package.json', { dependencies: 'next' }),
    /Invalid manifest dependencies: apps\/x\/package.json/,
  );
  assert.throws(
    () => parseManifest('apps/x/package.json', { scripts: { build: 1 } }),
    /Invalid manifest script: apps\/x\/package.json/,
  );
  assert.throws(
    () => parseManifest('apps/x/package.json', null),
    /Invalid manifest: apps\/x\/package.json/,
  );
});

void test('the gate reports every module no product entrypoint reaches', () => {
  assert.deepEqual(
    gateViolations(
      [
        { source: 'packages/p/src/only-tests.ts', roots: ['tests'] },
        { source: 'packages/p/src/nothing.ts', roots: [] },
      ],
      [],
    ),
    [
      'unreachable from product entrypoints: packages/p/src/nothing.ts',
      'unreachable from product entrypoints: packages/p/src/only-tests.ts (tests)',
    ],
  );
});

void test('a documented exemption clears its module', () => {
  const exemptions = [
    {
      source: 'packages/p/src/kept.ts',
      reason: 'waits on a founder decision',
      date: '2026-12-14',
    },
  ];
  assert.deepEqual(
    gateViolations(
      [{ source: 'packages/p/src/kept.ts', roots: ['tests'] }],
      exemptions,
    ),
    [],
  );
});

void test('stale or undocumented exemptions fail the gate', () => {
  const exemptions = [
    { source: 'packages/p/src/live.ts', reason: 'moved', date: '2026-12-14' },
    { source: 'packages/p/src/blank.ts', reason: '', date: '2026-12-14' },
    { source: 'packages/p/src/dated.ts', reason: 'kept', date: 'later' },
    {
      source: 'packages/p/src/impossible.ts',
      reason: 'kept',
      date: '2026-13-45',
    },
  ];
  assert.deepEqual(
    gateViolations(
      [
        { source: 'packages/p/src/blank.ts', roots: [] },
        { source: 'packages/p/src/dated.ts', roots: [] },
        { source: 'packages/p/src/impossible.ts', roots: [] },
      ],
      exemptions,
    ),
    [
      'exemption needs a reason and a YYYY-MM-DD date: packages/p/src/blank.ts',
      'exemption needs a reason and a YYYY-MM-DD date: packages/p/src/dated.ts',
      'exemption needs a reason and a YYYY-MM-DD date: packages/p/src/impossible.ts',
      'stale exemption: packages/p/src/live.ts',
    ],
  );
});

void test('Next convention files are entrypoints only where Next is a dependency', () => {
  assert.deepEqual(
    nextConventionEntrypoints(
      'apps/explorer',
      ['next', 'react'],
      [
        'apps/explorer/lib/view.ts',
        'apps/explorer/middleware.ts',
        'apps/explorer/next.config.ts',
      ],
    ),
    ['apps/explorer/middleware.ts', 'apps/explorer/next.config.ts'],
  );
  assert.deepEqual(
    nextConventionEntrypoints(
      'apps/node',
      ['@gyblos/node'],
      ['apps/node/middleware.ts'],
    ),
    [],
  );
  assert.deepEqual(
    nextConventionEntrypoints('apps/docs', ['next'], ['apps/docs/lib/view.ts']),
    [],
  );
});

void test('only a Next app middlewares imports count as product reachable', () => {
  const modules = [
    {
      source: 'apps/explorer/middleware.ts',
      dependencies: ['apps/explorer/lib/cookie.ts'],
    },
    { source: 'apps/explorer/lib/cookie.ts', dependencies: [] },
    {
      source: 'apps/node/middleware.ts',
      dependencies: ['packages/p/src/orphan.ts'],
    },
    { source: 'packages/p/src/orphan.ts', dependencies: [] },
  ];
  const entrypoints = declaredEntrypoints(
    [
      { base: 'apps/explorer', scripts: {}, dependencies: ['next'] },
      { base: 'apps/node', scripts: {}, dependencies: ['@gyblos/node'] },
    ],
    ['apps/x/src/bin.ts'],
    modules.map((module) => module.source),
  );
  assert.deepEqual(entrypoints, [
    'apps/explorer/middleware.ts',
    'apps/x/src/bin.ts',
  ]);
  assert.deepEqual(unreachableModules(modules, entrypoints), [
    { source: 'apps/node/middleware.ts', roots: [] },
    { source: 'packages/p/src/orphan.ts', roots: [] },
  ]);
});
