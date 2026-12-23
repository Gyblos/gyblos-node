// Checks the repo's standards and version-metadata lints; it must never initialize product applications.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { ESLint, Linter } from 'eslint';

import standards from './code-standards';

const eslint = new ESLint();
// Each snippet is linted as its own virtual file that is not on disk. Reusing a
// path (real or virtual) lets the typed program serve stale source on Linux.
const fixtures = 'packages/core/src/standards-fixture-*.ts';
const snippetLint = new ESLint({
  overrideConfig: {
    files: [fixtures],
    languageOptions: {
      parserOptions: {
        project: null,
        projectService: {
          allowDefaultProject: [fixtures],
          // One virtual file per snippet; the default cap is 8.
          maximumDefaultProjectFileMatchCount_THIS_WILL_SLOW_DOWN_LINTING: 64,
        },
        tsconfigRootDir: resolve('.'),
      },
    },
  },
});
let snippet = 0;

void test('ESLint loads its TypeScript rules without a preloaded loader', async () => {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const nodeOptions = process.allowedNodeEnvironmentFlags.has(
    '--no-experimental-strip-types',
  )
    ? ['--no-experimental-strip-types']
    : [];
  await promisify(execFile)(
    process.execPath,
    [
      ...nodeOptions,
      'node_modules/eslint/bin/eslint.js',
      'tooling/check-boundaries.ts',
    ],
    { cwd: resolve('.'), env },
  );
});

async function rules(code: string) {
  snippet += 1;
  const filePath = resolve(fixtures.replace('*', String(snippet)));
  const [result] = await snippetLint.lintText(code, { filePath });
  return result!.messages.map((message) => message.ruleId);
}

void test('standards lint rejects layout, opaque names and nonlocal relative imports', async () => {
  for (const path of [
    'evidence/synthetic-private.mjs',
    'lab/evidence/synthetic-private.mjs',
  ])
    assert.equal(await eslint.isPathIgnored(resolve(path)), true);
  assert.deepEqual(
    await rules('export function run() {}\ninterface Later {}'),
    [],
  );
  assert.ok(
    (await rules('// explanation\nexport const value = 1;')).includes(
      'gyblos/no-new-comments',
    ),
  );
  assert.deepEqual(await rules('const hidden = 1;'), []);
  assert.ok(
    (await rules('const value = { limit: 1 } as { limit: number };')).includes(
      '@typescript-eslint/consistent-type-assertions',
    ),
  );
  assert.ok(
    (
      await rules(
        'export function longStep() {\n' + 'void 0;\n'.repeat(81) + '}',
      )
    ).includes('max-lines-per-function'),
  );
  assert.ok((await rules('// line\n'.repeat(401))).includes('max-lines'));
  assert.ok(
    (await rules('const first = 1, second = 2;')).includes(
      'no-restricted-syntax',
    ),
  );
  assert.deepEqual(
    await rules(
      'export function run(i: number, tx: number) { return i + tx; }',
    ),
    [],
  );
  assert.ok(
    (await rules('Promise.resolve();')).includes(
      '@typescript-eslint/no-floating-promises',
    ),
  );
  assert.ok(
    (await rules('export function run(c: string) { return c; }')).includes(
      'gyblos/structure',
    ),
  );
  assert.ok(
    (await rules("import { value } from '../../config/src/index';")).includes(
      'gyblos/package-boundaries',
    ),
  );
  assert.ok(
    (
      await rules("export { value } from '../../config/src/index.js';")
    ).includes('gyblos/package-boundaries'),
  );
  assert.ok(
    (await rules("import { run } from '../../../scripts/run.js';")).includes(
      'gyblos/package-boundaries',
    ),
  );
  for (const dynamic of [
    "export async function load() { return import('../../config/src/index.js'); }",
    'export async function load() { return import(`../../config/src/index.js`); }',
  ])
    assert.ok((await rules(dynamic)).includes('gyblos/package-boundaries'));
  assert.deepEqual(
    await rules("export async function load() { return import('./local'); }"),
    [],
  );
});

void test('packages below the apps never own the process boundary', async () => {
  const linter = new Linter();
  const rule = 'gyblos/no-process-globals';
  const configuration: Linter.Config[] = [
    {
      plugins: {
        gyblos: standards as unknown as NonNullable<
          Linter.Config['plugins']
        >[string],
      },
      rules: { [rule]: 'error' },
    },
  ];
  const packageFile = resolve('packages/runtime/src/fixture.js');
  for (const code of [
    'export const entry = process.argv[1];',
    'process.exit(1);',
    'process.exitCode = 1;',
    'process.stdout.write("text");',
    "process['exit'](1);",
  ])
    assert.equal(
      linter
        .verify(code, configuration, { filename: packageFile })
        .filter((message) => message.ruleId === rule).length,
      1,
      code,
    );
  for (const code of [
    'process.stderr.write("text");',
    'export const platform = process.platform;',
  ])
    assert.deepEqual(
      linter.verify(code, configuration, { filename: packageFile }),
      [],
      code,
    );
  for (const filename of [
    resolve('apps/node/src/fixture.js'),
    resolve('lab/harness/src/fixture.js'),
    resolve('tests/support/fixture.js'),
    resolve('tooling/fixture.js'),
  ])
    assert.deepEqual(
      linter.verify(
        'export const entry = process.argv[1]; process.exit(0);',
        configuration,
        { filename },
      ),
      [],
      filename,
    );
  const results = await eslint.lintFiles(['packages/runtime/src/process.ts']);
  assert.equal(
    results.reduce((sum, result) => sum + result.errorCount, 0),
    0,
  );
});

void test('destructuring or importing the process boundary is reported too', () => {
  const linter = new Linter();
  const rule = 'gyblos/no-process-globals';
  const configuration: Linter.Config[] = [
    {
      plugins: {
        gyblos: standards as unknown as NonNullable<
          Linter.Config['plugins']
        >[string],
      },
      rules: { [rule]: 'error' },
    },
  ];
  const packageFile = resolve('packages/runtime/src/fixture.js');
  for (const code of [
    'const { argv } = process;',
    'const { exit } = process;',
    'const { argv: entry } = process;',
    'const { stdout } = process;',
    'const { argv = [] } = process;',
    "const { ['argv']: entry } = process;",
    "import { argv } from 'node:process';",
    "import { exit } from 'process';",
    "import process from 'node:process';",
    "import * as nodeProcess from 'node:process';",
  ])
    assert.ok(
      linter
        .verify(code, configuration, { filename: packageFile })
        .some((message) => message.ruleId === rule),
      code,
    );
  for (const code of [
    'const { stderr } = process;',
    'const { env } = process;',
    'const { cwd } = process;',
    'const { platform } = process;',
    "import { stderr } from 'node:process';",
  ])
    assert.deepEqual(
      linter.verify(code, configuration, { filename: packageFile }),
      [],
      code,
    );
});

void test('relative imports carry no code extension', async () => {
  const extension = 'gyblos/import-extensions';
  for (const code of [
    "export { a } from './a.ts';",
    "import { a } from './a.js'; export const b = a;",
    "export * from '../b.tsx';",
    "export async function load() { return import('./c.mjs'); }",
    'export async function load() { return import(`./d.js`); }',
    "export type T = import('./e.ts').E;",
    "export { f } from './f.cjs';",
  ])
    assert.equal(
      (await rules(code)).filter((rule) => rule === extension).length,
      1,
      code,
    );
  for (const code of [
    "export { a } from './a';",
    "import manifest from '../package.json' with { type: 'json' }; export const name = manifest;",
    "import './ui.css';",
    "export { value } from '@gyblos/config';",
    "import { readFile } from 'node:fs/promises'; export const read = readFile;",
    "export type T = import('./e').E;",
  ])
    assert.ok(!(await rules(code)).includes(extension), code);
});

void test('standards lint detects numeric values inside object literals', async () => {
  assert.ok(
    (await rules('export function timeout() { return 7000; }')).includes(
      'no-magic-numbers',
    ),
  );
  assert.deepEqual(
    await rules(
      'const ZERO = 0n;\ninterface Input { value: number }\nfunction prepare(input: Input) { return input.value; }\nexport function run(input: Input) { return prepare(input) + 1; }',
    ),
    [],
  );
});

void test('version metadata pins match installed-source manifests', async () => {
  const results = await eslint.lintFiles(['packages/config/src/versions.ts']);
  assert.equal(
    results.reduce((sum, result) => sum + result.errorCount, 0),
    0,
  );
});

void test('version metadata lint rejects a dependency pin mismatch', async () => {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-version-rule-'));
  try {
    await mkdir(join(directory, 'packages/config/src'), { recursive: true });
    await mkdir(join(directory, 'apps'));
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({ dependencies: { '@x402/core': '2.28.0' } }),
    );
    await writeFile(
      join(directory, 'packages/config/package.json'),
      JSON.stringify({ dependencies: { '@x402/core': '0.0.0' } }),
    );
    const linter = new Linter({ cwd: directory });
    const configuration: Linter.Config[] = [
      {
        files: ['**/*.ts'],
        plugins: {
          gyblos: standards as unknown as NonNullable<
            Linter.Config['plugins']
          >[string],
        },
        rules: { 'gyblos/version-pins': 'error' },
      },
    ];
    const filename = join(directory, 'packages/config/src/versions.ts');
    const inspect = () =>
      linter.verify('export const VERSION = "fixture";', configuration, {
        filename,
      });
    const messages = inspect();
    assert.ok(
      messages.some((message) => message.ruleId === 'gyblos/version-pins'),
    );
    await writeFile(
      join(directory, 'packages/config/package.json'),
      JSON.stringify({ dependencies: { '@x402/core': '2.28.0' } }),
    );
    // A generated-only leftover directory is not a workspace manifest.
    await mkdir(join(directory, 'packages/old-package/node_modules'), {
      recursive: true,
    });
    assert.deepEqual(inspect(), []);
    await mkdir(join(directory, 'lab/harness'), { recursive: true });
    await writeFile(
      join(directory, 'lab/harness/package.json'),
      JSON.stringify({ dependencies: { '@x402/core': '0.0.0' } }),
    );
    assert.ok(
      inspect().some((message) => message.ruleId === 'gyblos/version-pins'),
    );
  } finally {
    await rm(directory, { recursive: true });
  }
});

void test('lab workspace relative imports stay within their package', () => {
  const linter = new Linter();
  const configuration: Linter.Config[] = [
    {
      plugins: {
        gyblos: standards as unknown as NonNullable<
          Linter.Config['plugins']
        >[string],
      },
      rules: { 'gyblos/package-boundaries': 'error' },
    },
  ];
  for (const workspace of ['harness', 'facilitator']) {
    const filename = resolve('lab', workspace, 'src/fixture.js');
    for (const code of [
      "import { value } from '../../other/src/index.js';",
      "export { value } from '../../../packages/config/src/index.js';",
      "export * from '../../other/src/index.js';",
      "import('../../other/src/index.js');",
      'import(`../../other/src/index.js`);',
    ])
      assert.equal(
        linter
          .verify(code, configuration, { filename })
          .filter((message) => message.ruleId === 'gyblos/package-boundaries')
          .length,
        1,
      );
    assert.deepEqual(
      linter.verify("import { value } from './local.js';", configuration, {
        filename,
      }),
      [],
    );
    assert.deepEqual(
      linter.verify("import { value } from '@gyblos/config';", configuration, {
        filename,
      }),
      [],
    );
  }
});

void test('tests and lab tools cannot wait in a loop that has no limit', async () => {
  const linter = new Linter();
  const reported = async (path: string, code: string) => {
    const config = await eslint.calculateConfigForFile(path);
    const rule = config?.rules?.['no-restricted-syntax'];
    assert.ok(rule);
    return linter.verify(code, { rules: { 'no-restricted-syntax': rule } })
      .length;
  };
  for (const path of [
    'tests/lab/a.test.ts',
    'tests/support/a.ts',
    'lab/a.ts',
  ]) {
    for (const code of [
      'while (sent() === before) await delay(50);',
      'while (await running()) { await delay(50); }',
      'while (!ready) await sleep(50);',
    ])
      assert.equal(await reported(path, `async () => { ${code} }`), 1, code);
    for (const code of [
      'while (!ready() && Date.now() < deadline) await delay(50);',
      'while (active()) await delay(10, undefined, { signal });',
      'while (!ready()) { if (Date.now() > deadline) throw late; await delay(5); }',
      'while (more) await read();',
    ])
      assert.equal(await reported(path, `async () => { ${code} }`), 0, code);
  }
});
