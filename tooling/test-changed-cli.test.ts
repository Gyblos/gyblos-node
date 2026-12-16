import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const SCRIPT = resolve('tooling/test-changed-cli.ts');
const TSX = import.meta.resolve('tsx');

function fixture(context: { after: (callback: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'test-changed-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'CI fixture'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'ci@example.invalid'], {
    cwd: dir,
  });
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: dir });
  execFileSync('git', ['config', 'core.hooksPath', '/dev/null'], { cwd: dir });
  const fixtures: [string, string][] = [
    ['packages/core/src/offers.ts', 'export const offers = 1;\n'],
    [
      'tests/offers.test.ts',
      "import { test } from 'node:test';\nvoid test('fixture', () => {});\n",
    ],
    ['README.md', 'fixture\n'],
    [
      'tooling/thing.test.ts',
      "import { test } from 'node:test';\nvoid test('fixture', () => {});\n",
    ],
  ];
  for (const [path, text] of fixtures) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: dir });
  return dir;
}

function plan(cwd: string, ...args: string[]) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(
    process.execPath,
    ['--import', TSX, SCRIPT, '--dry-run', ...args],
    { cwd, env, encoding: 'utf8' },
  );
  assert.ifError(result.error);
  return result;
}

void test('resolves covering tests of a working tree change from a cold checkout', (context) => {
  const dir = fixture(context);
  writeFileSync(
    join(dir, 'packages/core/src/offers.ts'),
    'export const offers = 2;\n',
  );
  const result = plan(dir);
  assert.equal(result.stderr, '');
  assert.equal(result.status, 0);
  assert.match(
    result.stdout,
    /tests\/offers\.test\.ts <- packages\/core\/src\/offers\.ts/u,
  );
  assert.match(result.stdout, /node --import tsx --test /u);
  assert.match(result.stdout, /tests\/offers\.test\.ts/u);
});

void test('prints a fallback line for a changed file without a covering test', (context) => {
  const dir = fixture(context);
  writeFileSync(join(dir, 'README.md'), 'fixture, edited\n');
  const result = plan(dir);
  assert.equal(result.status, 0);
  assert.match(
    result.stdout,
    /no covering test found for README\.md — falling back to docs suite/u,
  );
});

void test('reports nothing to run when the tree matches the base', (context) => {
  const dir = fixture(context);
  const result = plan(dir);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /no changed files/u);
  assert.doesNotMatch(result.stdout, /node --import tsx --test/u);
});

void test('reads the change set against an explicit base', (context) => {
  const dir = fixture(context);
  execFileSync('git', ['checkout', '-qb', 'topic'], { cwd: dir });
  writeFileSync(join(dir, 'tests/offers.test.ts'), "import 'node:assert';\n");
  execFileSync('git', ['commit', '-qam', 'topic'], { cwd: dir });
  const result = plan(dir, '--base', 'HEAD~1');
  assert.equal(result.status, 0);
  assert.match(
    result.stdout,
    /tests\/offers\.test\.ts <- tests\/offers\.test\.ts/u,
  );
});

void test('counts a deleted source and runs the test that still covers it', (context) => {
  const dir = fixture(context);
  rmSync(join(dir, 'packages/core/src/offers.ts'));
  const result = plan(dir);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /1 changed file\(s\)/u);
  assert.match(
    result.stdout,
    /tests\/offers\.test\.ts <- packages\/core\/src\/offers\.ts/u,
  );
});

void test('rejects an unknown argument instead of running nothing', (context) => {
  const dir = fixture(context);
  writeFileSync(
    join(dir, 'packages/core/src/offers.ts'),
    'export const offers = 3;\n',
  );
  const result = plan(dir, 'origin/develop');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unexpected argument origin\/develop/u);
  assert.doesNotMatch(result.stdout, /no changed files/u);
});

void test('refuses a base that git would read as an option', (context) => {
  const dir = fixture(context);
  const target = join(dir, 'written-by-git');
  const result = plan(dir, '--base', `--output=${target}`);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--base needs a ref/u);
  assert.equal(existsSync(target), false);
});

void test('fails on a base ref that does not exist', (context) => {
  const dir = fixture(context);
  const result = plan(dir, '--base', 'no-such-ref');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no-such-ref/u);
});

void test('names the files it will run for a change covered only by a fallback suite', (context) => {
  const dir = fixture(context);
  writeFileSync(join(dir, 'package.json'), '{}\n');
  const result = plan(dir);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /falling back to tooling suite/u);
  assert.match(result.stdout, /test:changed: \d+ test file\(s\)/u);
  assert.doesNotMatch(result.stdout, /no test files to run/u);
});

void test('never queues the old name of a renamed test file', (context) => {
  const dir = fixture(context);
  execFileSync(
    'git',
    ['mv', 'tests/offers.test.ts', 'tests/offers-core.test.ts'],
    {
      cwd: dir,
    },
  );
  const result = plan(dir);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /tests\/offers-core\.test\.ts/u);
  assert.doesNotMatch(result.stdout, /tests\/offers\.test\.ts/u);
});
