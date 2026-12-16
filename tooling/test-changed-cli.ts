import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, globSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FALLBACK_SUITES,
  selectTests,
  TEST_FILE,
  type SuiteName,
} from './test-changed';
import { testConcurrency } from './test-suites';

type Git = (args: string[]) => string;

interface Change {
  path: string;
  previous?: string;
  deleted: boolean;
}

const GIT_OUTPUT_BYTES = 67_108_864;
const BASE_FLAG = '--base';
const DRY_RUN_FLAG = '--dry-run';
const CHANGE_FIELDS = 2;
const RENAME_FIELDS = 3;
const OPTION = /^-/;
const USAGE = `Usage: test:changed [${BASE_FLAG} <ref>] [${DRY_RUN_FLAG}]`;

function parsedArguments(argv: readonly string[]) {
  const accepted = new Set([BASE_FLAG, DRY_RUN_FLAG]);
  let base: string | undefined;
  let seenBase = false;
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
    if (seenBase) throw new Error(`${USAGE}: ${BASE_FLAG} repeated`);
    seenBase = true;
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
    const path = fields[index + 1] ?? '';
    if (status === 'D') changes.push({ path, deleted: true });
    else changes.push({ path, deleted: false });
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

function suiteTests(root: string, suite: SuiteName): string[] {
  return globSync(FALLBACK_SUITES[suite].patterns, {
    cwd: root,
    exclude: (name) => name === 'node_modules',
  })
    .filter((path) => statSync(resolve(root, path)).isFile())
    .sort();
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
  if (
    git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`]).trim() === ''
  )
    throw new Error(`${BASE_FLAG} ${base} is not a commit`);
  const changes = changesSince(git, base);
  if (changes.length === 0) {
    console.log(`test:changed: no changed files against ${base}.`);
    return;
  }
  const inventory = git([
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
  const removed = changes.filter(
    (change) => change.deleted && TEST_FILE.test(change.path),
  );
  const paths = changes.flatMap((change) => {
    if (change.deleted && TEST_FILE.test(change.path)) return [];
    const both = change.previous === undefined ? [] : [change.previous];
    return [change.path, ...both];
  });
  const selection = selectTests(paths, inventory);
  console.log(
    `test:changed: ${changes.length} changed file(s) against ${base}`,
  );
  for (const entry of selection.changes)
    console.log(`  ${entry.tests.join(' ')} <- ${entry.path}`);
  for (const fallback of selection.fallbacks)
    console.log(
      `  no covering test found for ${fallback.path} — falling back to ${fallback.suite} suite (${[...FALLBACK_SUITES[fallback.suite].patterns, ...(FALLBACK_SUITES[fallback.suite].scripts ?? [])].join(', ')})`,
    );
  for (const removedPath of removed)
    console.log(`  removed test ${removedPath.path} has nothing to run`);
  const files = new Set(selection.tests);
  const scripts = new Set<string>();
  for (const fallback of selection.fallbacks) {
    for (const file of suiteTests(root, fallback.suite)) files.add(file);
    for (const script of FALLBACK_SUITES[fallback.suite].scripts ?? [])
      if (existsSync(resolve(root, script))) scripts.add(script);
  }
  if (selection.fallbacks.some((fallback) => fallback.suite === 'docs'))
    console.log(
      'test:changed: the docs suite covers the instruction and link checks; the site export tests need pnpm docs:build && pnpm docs:test (CI runs them)',
    );
  const ordered = [...files].sort();
  const commands: string[][] = ordered.length
    ? [
        [
          process.execPath,
          '--import',
          'tsx',
          '--test',
          `--test-concurrency=${testConcurrency(availableParallelism())}`,
          ...ordered,
        ],
      ]
    : [];
  for (const script of [...scripts].sort()) commands.push(['bash', script]);
  if (ordered.length > 0)
    console.log(`test:changed: ${ordered.length} test file(s)`);
  else console.log('test:changed: no test files to run.');
  if (commands.length === 0) return;
  if (dryRun) {
    for (const command of commands) console.log(command.join(' '));
    return;
  }
  for (const command of commands) {
    const result = spawnSync(command[0] ?? 'node', command.slice(1), {
      cwd: root,
      stdio: 'inherit',
    });
    if ((result.status ?? 1) !== 0) {
      process.exitCode = result.status ?? 1;
      return;
    }
  }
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
