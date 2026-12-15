import { execFileSync, spawnSync } from 'node:child_process';
import { globSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { changedSources } from './comments-cli';
import { FALLBACK_PATTERNS, selectTests, type SuiteName } from './test-changed';
import { testConcurrency } from './test-suites';

type Git = (args: string[]) => string;

const GIT_OUTPUT_BYTES = 67_108_864;
const BASE_FLAG = '--base';
const DRY_RUN_FLAG = '--dry-run';

function parsedArguments(argv: readonly string[]) {
  const baseIndex = argv.indexOf(BASE_FLAG);
  return {
    base: baseIndex === -1 ? 'HEAD' : (argv[baseIndex + 1] ?? ''),
    dryRun: argv.includes(DRY_RUN_FLAG),
  };
}

function repositoryRoot(): string {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  }).trim();
}

function suiteTests(root: string, suite: SuiteName): string[] {
  return globSync(FALLBACK_PATTERNS[suite], {
    cwd: root,
    exclude: (name) => name === 'node_modules',
  })
    .filter((path) => statSync(resolve(root, path)).isFile())
    .sort();
}

function run(): void {
  const { base, dryRun } = parsedArguments(process.argv.slice(2));
  if (base.length === 0) throw new Error(`Usage: ${BASE_FLAG} <ref>`);
  const root = repositoryRoot();
  const git: Git = (args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: GIT_OUTPUT_BYTES,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const changed = changedSources(git, base);
  if (changed.length === 0) {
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
  const selection = selectTests(
    changed.map(([path]) => path),
    inventory,
  );
  console.log(
    `test:changed: ${changed.length} changed file(s) against ${base}`,
  );
  for (const entry of selection.changes)
    console.log(`  ${entry.tests.join(' ')} <- ${entry.path}`);
  for (const fallback of selection.fallbacks)
    console.log(
      `  no covering test found for ${fallback.path} — falling back to ${fallback.suite} suite (${FALLBACK_PATTERNS[fallback.suite].join(', ')})`,
    );
  const files = new Set(selection.tests);
  for (const fallback of selection.fallbacks)
    for (const file of suiteTests(root, fallback.suite)) files.add(file);
  const ordered = [...files].sort();
  if (ordered.length === 0) {
    console.log('test:changed: no test files to run.');
    return;
  }
  const command = [
    'node',
    '--import',
    'tsx',
    '--test',
    `--test-concurrency=${testConcurrency(availableParallelism())}`,
    ...ordered,
  ];
  console.log(`test:changed: ${ordered.length} test file(s)`);
  if (dryRun) {
    console.log(command.join(' '));
    return;
  }
  const result = spawnSync(command[0] ?? 'node', command.slice(1), {
    cwd: root,
    stdio: 'inherit',
  });
  process.exitCode = result.status ?? 1;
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
