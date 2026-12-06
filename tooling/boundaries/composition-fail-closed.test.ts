import assert from 'node:assert/strict';
import { rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { analyze } from './analyze';
import { sources } from './composition-fixture';
import { fixture } from './fixture';

const FAIL_CLOSED = [
  [
    'mutated or indirect entrypoint arrays',
    "import { build } from 'esbuild'; const entries = ['src/main.ts']; entries.push('../node/src/buyer-worker.ts'); await build({ entryPoints: entries });",
  ],
  [
    'indirect build options',
    "import { build } from 'esbuild'; const options = { entryPoints: ['src/main.ts'] }; await build(options);",
  ],
  [
    'computed build option names',
    "import { build } from 'esbuild'; await build({ ['entry' + 'Points']: ['src/main.ts'] });",
  ],
  [
    'a configurable working directory',
    "import { build } from 'esbuild'; await build({ absWorkingDir: '/repo', entryPoints: ['src/main.ts'] });",
  ],
  [
    'Windows path separators',
    "import { build } from 'esbuild'; await build({ entryPoints: ['..\\\\node\\\\src\\\\buyer-worker.ts'] });",
  ],
  [
    'absolute paths',
    "import { build } from 'esbuild'; await build({ entryPoints: ['/repo/apps/node/src/buyer-worker.ts'] });",
  ],
  [
    'dynamic entrypoint values',
    "import { build } from 'esbuild'; await build({ entryPoints: process.env.ENTRYPOINTS });",
  ],
  [
    'rebound esbuild functions',
    "import { build } from 'esbuild'; const makeBuild = build; await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'dynamic esbuild imports',
    "const { build: makeBuild } = await import('esbuild'); await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'indirect dynamic module names',
    "const name = 'esbuild'; const { build: makeBuild } = await import(name); await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'createRequire module loaders',
    "import { createRequire } from 'node:module'; const load = createRequire(import.meta.url); const esbuildModule = load('esbuild'); await esbuildModule.build({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'destructured runtime module factories',
    "const { createRequire: cr } = await import('node:module'); const load = cr(import.meta.url); const { build: makeBuild } = load('esbuild'); await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'rebound module factory functions',
    "import { createRequire } from 'node:module'; const factory = createRequire; const load = factory(import.meta.url); const { build: makeBuild } = load('esbuild'); await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'working-directory mutation',
    "import { build } from 'esbuild'; process.chdir('../..'); await build({ entryPoints: ['apps/node/src/buyer-worker.ts'] });",
  ],
  [
    'namespace module factories',
    "import * as module from 'node:module'; const { createRequire: cr } = module; const load = cr(import.meta.url); const { build: makeBuild } = load('esbuild'); await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'assigned module loaders',
    "import { createRequire } from 'node:module'; let load; load = createRequire(import.meta.url); const { build: makeBuild } = load('esbuild'); await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'aliased working-directory mutation',
    "import { build } from 'esbuild'; const cd = process.chdir; cd('../..'); await build({ entryPoints: ['apps/node/src/buyer-worker.ts'] });",
  ],
  [
    'builtin module factory access',
    "const { createRequire: cr } = process.getBuiltinModule('node:module'); const load = cr(import.meta.url); const { build: makeBuild } = load('esbuild'); await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'CommonJS require module loading',
    "const { build: makeBuild } = require('esbuild'); makeBuild({ entryPoints: ['../node/src/buyer-worker.ts'] });",
  ],
  [
    'default exports hidden in named import bindings',
    "import { default as esbuild } from 'esbuild'; await esbuild.build({ entryPoints: ['../node/src/buyer-worker.ts'] });",
  ],
  [
    'dot-segment esbuild module paths',
    "import { build } from '../../../node_modules/x/../esbuild'; await build({ entryPoints: ['../node/src/buyer-worker.ts'] });",
  ],
  [
    'evaluated dynamic module loading',
    "eval(\"import('esbuild').then(({ build }) => build({ entryPoints: ['../node/src/buyer-worker.ts'] }))\");",
  ],
  [
    'function-constructed dynamic module loading',
    "new Function(\"return import('esbuild').then(({ build }) => build({ entryPoints: ['../node/src/buyer-worker.ts'] }))\")();",
  ],
  [
    'vm dynamic module execution',
    "import vm from 'node:vm'; vm.runInThisContext(\"import('esbuild').then(({ build }) => build({ entryPoints: ['../node/src/buyer-worker.ts'] }))\");",
  ],
  [
    'module loader hook registration',
    "import { register } from 'node:module'; register('./hook.mts', import.meta.url); const { build: makeBuild } = await import('./benign.ts'); await makeBuild({ entryPoints: ['../node/src/buyer-worker.ts'] });",
    {
      'apps/desktop/scripts/hook.mts':
        'export async function resolve(specifier, context, next) { return next(specifier, context); }',
      'apps/desktop/scripts/benign.ts': 'export function build() {}',
    },
  ],
  [
    'computed builtin module factory access',
    "const key = 'getBuiltinModule'; const { createRequire: makeRequire } = process[key]('node:module'); const load = makeRequire(import.meta.url); const esbuildModule = load('esbuild'); await esbuildModule.build({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'aliased process computed access',
    "import { build } from 'esbuild'; const proc = process; const key = 'chdir'; proc[key]('../..'); await build({ entryPoints: ['apps/node/src/buyer-worker.ts'] });",
  ],
  [
    'computed working-directory mutation access',
    "import { build } from 'esbuild'; const key = 'chdir'; process[key]('../..'); await build({ entryPoints: ['apps/node/src/buyer-worker.ts'] });",
  ],
  [
    'non-executable asset entrypoints',
    "import { build } from 'esbuild'; await build({ entryPoints: ['src/styles.css'] });",
    {
      'apps/desktop/src/styles.css':
        "@import '../../buyer/src/desktop-worker.css';",
      'apps/buyer/src/desktop-worker.css': 'body { color: red; }',
    },
  ],
  [
    'input loader remapping',
    "import { build } from 'esbuild'; await build({ entryPoints: ['src/main.ts'], loader: { '.txt': 'ts' } });",
  ],
  [
    'TypeScript import-equals module loading',
    "import esbuild = require('esbuild'); esbuild.build({ entryPoints: ['../node/src/buyer-worker.ts'] });",
  ],
  [
    'aliased CommonJS require loading',
    "const loadModule = require; const { build: makeBuild } = loadModule('esbuild'); makeBuild({ entryPoints: ['../node/src/buyer-worker.ts'] });",
  ],
  [
    'CommonJS module object loading',
    "const { build: makeBuild } = module.require('esbuild'); makeBuild({ entryPoints: ['../node/src/buyer-worker.ts'] });",
  ],
  [
    'wrapped module factories',
    "import { createRequire } from 'node:module'; const factory = () => createRequire(import.meta.url); const load = factory(); const { build: makeBuild } = load('esbuild'); await makeBuild({ entryPoints: ['src/main.ts'] });",
  ],
  [
    'indirect working-directory mutation calls',
    "import { build } from 'esbuild'; process.chdir.call(process, '../..'); await build({ entryPoints: ['apps/node/src/buyer-worker.ts'] });",
  ],
  [
    'injected input files',
    "import { build } from 'esbuild'; await build({ entryPoints: ['src/main.ts'], inject: ['../buyer/src/desktop-worker.ts'] });",
  ],
  [
    'stdin inputs',
    "import { build } from 'esbuild'; await build({ stdin: { contents: \"import '../buyer/src/desktop-worker.ts';\", resolveDir: 'src' } });",
  ],
  [
    'alias path remapping',
    "import { build } from 'esbuild'; await build({ entryPoints: ['src/main.ts'], alias: { benign: '../buyer/src/desktop-worker.ts' } });",
  ],
  [
    'plugin resolution hooks',
    "import { build } from 'esbuild'; await build({ entryPoints: ['src/main.ts'], plugins: [{ name: 'x', setup(api) { api.onLoad({ filter: /x/ }, () => ({ contents: \"import '../buyer/src/desktop-worker.ts';\" })); } }] });",
  ],
] as const;

for (const [name, source, extra] of FAIL_CLOSED)
  void test(`${name} fail closed`, async () => {
    await fixture(
      sources({
        ...extra,
        'apps/desktop/scripts/build.ts': source,
        'apps/desktop/src/main.ts': 'export const value = 1;',
        'apps/node/src/buyer-worker.ts': 'export const value = 1;',
      }),
      async (files, root) => {
        await assert.rejects(analyze(files, root), /Cannot statically analyze/);
      },
    );
  });

void test('directory entrypoint targets fail validation', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/build.ts':
        "import { build } from 'esbuild'; await build({ entryPoints: ['../node'] });",
      'apps/node/index.ts': 'export const value = 1;',
    }),
    async (files, root) => {
      await assert.rejects(
        analyze(files, root),
        /(?:Cannot validate|Cannot statically analyze) entry points/,
      );
    },
  );
});

void test('missing entrypoint targets fail validation', async () => {
  await fixture(
    sources({
      'apps/desktop/scripts/build.ts':
        "import { build } from 'esbuild'; await build({ entryPoints: ['src/missing.ts'] });",
    }),
    async (files, root) => {
      await assert.rejects(
        analyze(files, root),
        /Cannot validate entry points/,
      );
    },
  );
});

void test(
  'symlinked entrypoint targets fail validation',
  { skip: process.platform === 'win32' },
  async () => {
    await fixture(
      sources({
        'apps/desktop/scripts/build.ts':
          "import { build } from 'esbuild'; await build({ entryPoints: ['../buyer/src/desktop-worker.ts'] });",
        'apps/buyer/src/desktop-worker.ts': 'export const value = 1;',
      }),
      async (files, root) => {
        const target = join(root, 'apps/buyer/src/desktop-worker.ts');
        await rm(target);
        await symlink('../../../node/src/buyer-worker.ts', target);
        await assert.rejects(
          analyze(files, root),
          /Cannot validate entry points|Unsafe source path/,
        );
      },
    );
  },
);
