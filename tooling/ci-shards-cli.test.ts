// Exercise file discovery and failure propagation through the hosted shard entrypoint.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import ts from 'typescript';

function sharedConcurrencyImport(source: ts.SourceFile): string[] {
  const names: string[] = [];
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (statement.moduleSpecifier.text !== './test-suites') continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      names.push(...bindings.elements.map((element) => element.name.text));
    }
  }
  return names;
}

function runOptionsText(source: ts.SourceFile): string | undefined {
  let concurrency: string | undefined;
  const visit = (node: ts.Node): void => {
    if (concurrency !== undefined) return;
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'run'
    ) {
      const [options] = node.arguments;
      if (options && ts.isObjectLiteralExpression(options)) {
        const property = options.properties.find(
          (candidate) =>
            ts.isPropertyAssignment(candidate) &&
            ts.isIdentifier(candidate.name) &&
            candidate.name.text === 'concurrency',
        );
        if (property && ts.isPropertyAssignment(property)) {
          concurrency = property.initializer.getText(source);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return concurrency;
}

void test('the shard runner takes its concurrency from the shared test formula', () => {
  const file = 'tooling/ci-shards-cli.ts';
  const source = ts.createSourceFile(
    file,
    readFileSync(resolve(file), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  assert.ok(sharedConcurrencyImport(source).includes('testConcurrency'));
  assert.equal(
    runOptionsText(source),
    'testConcurrency(availableParallelism())',
  );
});

void test('runs literal paths exactly once, excludes dependencies and propagates a failing case', (context) => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-shard-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const journal = join(dir, 'executed');
  mkdirSync(join(dir, 'node_modules', 'example'), { recursive: true });
  for (const file of [
    'seller-a',
    'seller-[a]',
    'node_modules/example/dependency',
  ]) {
    writeFileSync(
      join(dir, file + '.test.cjs'),
      [
        "const { test } = require('node:test');",
        "const { appendFileSync } = require('node:fs');",
        "test('fixture', () => {",
        `  appendFileSync(${JSON.stringify(journal)}, ${JSON.stringify(file + '\n')});`,
        file === 'seller-[a]'
          ? "  throw new Error('intentional failure');"
          : '',
        '});',
      ].join('\n'),
    );
  }
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      'tooling/ci-shards-cli.ts',
      '1/1',
      join(dir, '**/*.test.cjs'),
    ],
    { env, encoding: 'utf8' },
  );
  assert.ifError(result.error);
  assert.deepEqual(readFileSync(journal, 'utf8').trimEnd().split('\n').sort(), [
    'seller-[a]',
    'seller-a',
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /intentional failure/);
});

void test('a shard fails on skipped CLI E2E and desktop journey cases but allows unrelated skips', (context) => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-shard-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const lab = join(dir, 'tests', 'lab');
  mkdirSync(lab, { recursive: true });
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  for (const file of [
    'optional',
    'cli-e2e-example',
    'desktop-journey',
    'desktop-journey-example',
  ]) {
    const path = join(lab, file + '.test.ts');
    writeFileSync(
      path,
      "import { test } from 'node:test';\nvoid test('fixture', { skip: 'missing prerequisite' }, () => {});\n",
    );
    const result = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'tooling/ci-shards-cli.ts', '1/1', path],
      { env, encoding: 'utf8' },
    );
    assert.ifError(result.error);
    assert.match(result.stdout, /missing prerequisite/);
    assert.equal(result.status, file === 'optional' ? 0 : 1);
  }
});

void test('lists a shard selection without running any of its files', (context) => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-shard-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = ['a', 'b'].map((name) => join(dir, `${name}.test.cjs`));
  for (const file of files)
    writeFileSync(file, "throw new Error('a listed shard must not run');\n");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      'tooling/ci-shards-cli.ts',
      '--files',
      '1/1',
      join(dir, '**/*.test.cjs'),
    ],
    { env, encoding: 'utf8' },
  );
  assert.ifError(result.error);
  assert.equal(result.stderr, '');
  assert.equal(result.status, 0);
  assert.equal(result.stdout, `${files.join(' ')}\n`);
});
