import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, globSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { run as runTests } from 'node:test';
import { spec } from 'node:test/reporters';
import { fileURLToPath } from 'node:url';

import {
  FALLBACK_SUITES,
  selectTests,
  TEST_FILE,
  type SuiteName,
  type TestSelection,
} from './test-changed';
import { testConcurrency } from './test-suites';

type Git = (args: string[]) => string;

interface Change {
  path: string;
  previous?: string;
  deleted: boolean;
}

interface Arguments {
  base: string;
  dryRun: boolean;
}

interface Plan {
  changes: Change[];
  selection: TestSelection;
  files: string[];
  scripts: string[];
}

const GIT_OUTPUT_BYTES = 67_108_864;
const BASE_FLAG = '--base';
const DRY_RUN_FLAG = '--dry-run';
const CHANGE_FIELDS = 2;
const RENAME_FIELDS = 3;
const OPTION = /^-/;
const USAGE = `Usage: test:changed [${BASE_FLAG} <ref>] [${DRY_RUN_FLAG}]`;

function parsedArguments(argv: readonly string[]): Arguments {
  const accepted = new Set([BASE_FLAG, DRY_RUN_FLAG]);
  let base: string | undefined;
  let dryRun = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? '';
    if (!accepted.has(argument))
      throw new Error(`${USAGE}: unexpected argument ${argument}`);
    if (argument === DRY_RUN_FLAG) {
      if (dryRun) throw new Error(`${USAGE}: ${DRY_RUN_FLAG} repeated`);
      dryRun = true;
      continue;
    }
    if (base !== undefined) throw new Error(`${USAGE}: ${BASE_FLAG} repeated`);
    const value = argv[index + 1];
    if (value === undefined || OPTION.test(value))
      throw new Error(`${USAGE}: ${BASE_FLAG} needs a ref`);
    base = value;
    index += 1;
  }
  return { base: base ?? 'HEAD', dryRun };
}

function repositoryRoot(): string {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  }).trim();
}

function changesSince(git: Git, ref: string): Change[] {
  const base = git(['merge-base', ref, 'HEAD']).trim();
  const fields = git(['diff', '--name-status', '-z', '-M', base, '--']).split(
    '\0',
  );
  const changes: Change[] = [];
  for (let index = 0; index < fields.length - 1;) {
    const status = fields[index] ?? '';
    if (/^[RC]/.test(status)) {
      changes.push({
        path: fields[index + 2] ?? '',
        previous: fields[index + 1],
        deleted: false,
      });
      index += RENAME_FIELDS;
      continue;
    }
    changes.push({
      path: fields[index + 1] ?? '',
      deleted: status === 'D',
    });
    index += CHANGE_FIELDS;
  }
  for (const path of git([
    'ls-files',
    '--others',
    '--exclude-standard',
    '-z',
  ]).split('\0'))
    if (path) changes.push({ path, deleted: false });
  return changes;
}

function testInventory(git: Git): string[] {
  return git([
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    '*.test.ts',
  ])
    .split('\0')
    .filter((path) => path.length > 0);
}

function suiteTests(root: string, suite: SuiteName): string[] {
  return globSync(FALLBACK_SUITES[suite].patterns, {
    cwd: root,
    exclude: (name) => name === 'node_modules',
  })
    .filter((path) => statSync(resolve(root, path)).isFile())
    .sort();
}

function describe(changes: Change[]): string[] {
  return changes.flatMap((change) => {
    if (change.deleted && TEST_FILE.test(change.path)) return [];
    const previous =
      change.previous === undefined || TEST_FILE.test(change.previous)
        ? []
        : [change.previous];
    return [change.path, ...previous];
  });
}

function testCommand(files: readonly string[]): string {
  return ['node', '--import', 'tsx', '--test', ...files].join(' ');
}

function plan(root: string, git: Git, base: string): Plan {
  const changes = changesSince(git, base);
  const selection = selectTests(describe(changes), testInventory(git));
  const files = new Set(selection.tests);
  const scripts = new Set<string>();
  for (const fallback of selection.fallbacks) {
    for (const file of suiteTests(root, fallback.suite)) files.add(file);
    for (const script of FALLBACK_SUITES[fallback.suite].scripts ?? [])
      if (existsSync(resolve(root, script))) scripts.add(script);
  }
  const ordered = [...files].sort();
  return { changes, selection, files: ordered, scripts: [...scripts].sort() };
}

function report(
  base: string,
  { changes, selection, files, scripts }: Plan,
  dryRun: boolean,
): void {
  console.log(
    `test:changed: ${changes.length} changed file(s) against ${base}`,
  );
  for (const entry of selection.changes)
    console.log(`  ${entry.tests.join(' ')} <- ${entry.path}`);
  for (const fallback of selection.fallbacks) {
    const suite = FALLBACK_SUITES[fallback.suite];
    console.log(
      `  no covering test found for ${fallback.path} — falling back to ${fallback.suite} suite (${[...suite.patterns, ...(suite.scripts ?? [])].join(', ')})`,
    );
  }
  for (const change of changes)
    if (change.deleted && TEST_FILE.test(change.path))
      console.log(`  removed test ${change.path} has nothing to run`);
  if (selection.fallbacks.some((fallback) => fallback.suite === 'docs'))
    console.log(
      'test:changed: the docs suite covers the instruction and link checks; the site export tests need pnpm docs:build && pnpm docs:test (CI runs them)',
    );
  console.log(
    files.length === 0
      ? 'test:changed: no test files to run.'
      : `test:changed: ${files.length} test file(s), ${scripts.length} script(s)`,
  );
  if (dryRun) {
    if (files.length > 0) console.log(testCommand(files));
    for (const script of scripts) console.log(`bash ${script}`);
  }
}

function run(): void {
  const { base, dryRun } = parsedArguments(process.argv.slice(2));
  const root = repositoryRoot();
  const git: Git = (args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: GIT_OUTPUT_BYTES,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  try {
    git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`]);
  } catch {
    throw new Error(`${BASE_FLAG} ${base} is not a commit`);
  }
  const initial = changesSince(git, base);
  if (initial.length === 0) {
    console.log(`test:changed: no changed files against ${base}.`);
    return;
  }
  const planned = plan(root, git, base);
  report(base, planned, dryRun);
  if (dryRun) return;
  for (const script of planned.scripts) {
    const result = spawnSync('bash', [script], { cwd: root, stdio: 'inherit' });
    if (result.error !== undefined) {
      console.error(
        `test:changed: cannot run ${script}: ${result.error.message}`,
      );
      process.exitCode = 1;
      return;
    }
    if ((result.status ?? 1) !== 0) {
      process.exitCode = result.status ?? 1;
      return;
    }
  }
  if (planned.files.length === 0) return;
  const results = runTests({
    files: planned.files,
    concurrency: testConcurrency(availableParallelism()),
  });
  results.on('test:summary', ({ success }) => {
    if (!success) process.exitCode = 1;
  });
  results.compose(spec).pipe(process.stdout);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  try {
    run();
  } catch (error: unknown) {
    console.error(
      error instanceof Error ? error.message : 'test:changed failed.',
    );
    process.exitCode = 1;
  }
