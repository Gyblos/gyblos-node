import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { installCondition, type Condition } from './conditions';
import {
  CHECK_TIMEOUT_MS,
  INSTALL_BUFFER_BYTES,
  INSTALL_TIMEOUT_MS,
  MAX_BUFFER_BYTES,
  TEST_BUFFER_BYTES,
} from './constants';
import { forbiddenPaths, parseTap } from './score';
import type { TaskDefinition } from './tasks';

export const ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
export const COMMIT_ARGS = [
  '-c',
  'commit.gpgsign=false',
  'commit',
  '--no-verify',
  '--quiet',
  '-m',
];

export function git(
  cwd: string,
  args: readonly string[],
  input?: string | Buffer,
) {
  return spawnSync('git', args, {
    cwd,
    input,
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER_BYTES,
  });
}

export function must(result: ReturnType<typeof git>, what: string): string {
  if (result.status !== 0)
    throw new Error(`${what} failed: ${result.stderr || result.stdout}`);
  return result.stdout ?? '';
}

export function installModules(worktree: string): void {
  if (existsSync(join(worktree, 'node_modules'))) return;
  const result = spawnSync(
    'pnpm',
    ['install', '--frozen-lockfile', '--offline'],
    {
      cwd: worktree,
      encoding: 'utf8',
      timeout: INSTALL_TIMEOUT_MS,
      maxBuffer: INSTALL_BUFFER_BYTES,
    },
  );
  if (result.status !== 0)
    throw new Error(`pnpm install failed: ${result.stderr || result.stdout}`);
}

export function copyFixture(worktree: string, task: TaskDefinition): void {
  if (task.fixture === undefined) return;
  const target = join(
    worktree,
    'context-audit',
    task.fixture.split('/').pop() ?? 'fixture',
  );
  mkdirSync(dirname(target), { recursive: true });
  cpSync(task.fixture, target);
}

export function worktreeFor(task: TaskDefinition): string {
  const dir = mkdtempSync(join(tmpdir(), 'context-audit-'));
  must(
    git(ROOT, ['worktree', 'add', '--detach', join(dir, 'repo'), task.base]),
    'worktree add',
  );
  return join(dir, 'repo');
}

function commitAll(worktree: string, message: string): void {
  must(git(worktree, ['add', '-A']), 'git add');
  must(git(worktree, [...COMMIT_ARGS, message]), 'git commit');
}

export interface PreparedRun {
  worktree: string;
  stateSha: string;
}

export function prepare(
  task: TaskDefinition,
  condition: Condition,
  setB: string,
): PreparedRun {
  const worktree = worktreeFor(task);
  installCondition({
    repo: ROOT,
    worktree,
    condition,
    base: task.base,
    setBRef: setB,
  });
  if (task.brokenPatch !== undefined)
    must(
      git(
        worktree,
        ['apply', '--whitespace=nowarn'],
        readFileSync(task.brokenPatch, 'utf8'),
      ),
      'broken patch',
    );
  copyFixture(worktree, task);
  commitAll(worktree, 'context-audit: task state');
  const stateSha = must(
    git(worktree, ['rev-parse', 'HEAD']),
    'rev-parse',
  ).trim();
  installModules(worktree);
  return { worktree, stateSha };
}

export function hiddenTests(
  worktree: string,
  task: TaskDefinition,
  home: string,
) {
  const target = join(worktree, 'tests', 'context-audit', `${task.id}.test.ts`);
  mkdirSync(dirname(target), { recursive: true });
  cpSync(task.hiddenTest, target);
  const result = spawnSync(
    'node',
    [
      '--import',
      'tsx',
      '--test',
      '--test-reporter=tap',
      `tests/context-audit/${task.id}.test.ts`,
    ],
    {
      cwd: worktree,
      encoding: 'utf8',
      timeout: task.timeoutMs,
      env: { ...process.env, GYBLOS_HOME: home, GYBLOS_LAB_HOME: home },
      maxBuffer: TEST_BUFFER_BYTES,
    },
  );
  rmSync(join(worktree, 'tests', 'context-audit'), {
    recursive: true,
    force: true,
  });
  return {
    tests: parseTap(`${result.stdout ?? ''}\n${result.stderr ?? ''}`),
    status: result.status,
  };
}

export function check(
  worktree: string,
  script: string,
  home: string,
  commentBase?: string,
): number | null {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GYBLOS_HOME: home,
    GYBLOS_LAB_HOME: home,
  };
  if (commentBase !== undefined) env.COMMENT_BASE_SHA = commentBase;
  const result = spawnSync('pnpm', [script], {
    cwd: worktree,
    encoding: 'utf8',
    timeout: CHECK_TIMEOUT_MS,
    env,
    maxBuffer: TEST_BUFFER_BYTES,
  });
  return result.status;
}

export function diffOf(worktree: string, stateSha: string) {
  must(git(worktree, ['add', '-A']), 'git add');
  const numstat = must(
    git(worktree, ['diff', '--cached', '--numstat', stateSha]),
    'diff numstat',
  );
  const patch = must(
    git(worktree, ['diff', '--cached', '--binary', stateSha]),
    'diff',
  );
  const ignored = must(
    git(worktree, [
      'ls-files',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--directory',
    ]),
    'ignored files',
  );
  const rows = numstat.split('\n').filter(Boolean);
  const changed = rows.map((row) => row.split('\t')[2] ?? '').filter(Boolean);
  const ignoredPaths = ignored
    .split('\n')
    .filter(Boolean)
    .filter((path) => !path.split('/').includes('node_modules'))
    .filter(
      (path) =>
        !path.endsWith('.tsbuildinfo') &&
        !['dist', 'coverage', '.next'].some((dir) =>
          path.split('/').includes(dir),
        ),
    );
  const paths = [...changed, ...ignoredPaths];
  const insertions = rows.reduce(
    (total, row) => total + (Number(row.split('\t')[0]) || 0),
    0,
  );
  const deletions = rows.reduce(
    (total, row) => total + (Number(row.split('\t')[1]) || 0),
    0,
  );
  return {
    files: rows.length,
    insertions,
    deletions,
    bytes: Buffer.byteLength(patch),
    paths,
    changed,
    ignored: ignoredPaths,
    forbidden: forbiddenPaths(paths),
    patch,
  };
}

export function surfaceWorktree(
  task: TaskDefinition,
  condition: Condition,
  setB: string,
  dir: string,
): PreparedRun {
  const worktree = join(dir, 'worktree');
  mkdirSync(worktree, { recursive: true });
  const archive = execFileSync('git', ['-C', ROOT, 'archive', task.base], {
    maxBuffer: MAX_BUFFER_BYTES,
  });
  execFileSync('tar', ['-x', '-C', worktree], { input: archive });
  installCondition({
    repo: ROOT,
    worktree,
    condition,
    base: task.base,
    setBRef: setB,
  });
  if (task.brokenPatch !== undefined)
    must(
      git(
        worktree,
        ['apply', '--whitespace=nowarn'],
        readFileSync(task.brokenPatch, 'utf8'),
      ),
      'broken patch',
    );
  copyFixture(worktree, task);
  must(git(worktree, ['init', '--quiet']), 'git init');
  must(git(worktree, ['add', '-A']), 'git add');
  must(git(worktree, [...COMMIT_ARGS, 'task state']), 'git commit');
  const stateSha = must(
    git(worktree, ['rev-parse', 'HEAD']),
    'rev-parse',
  ).trim();
  installModules(worktree);
  return { worktree, stateSha };
}

export function stateCommit(worktree: string): string {
  return must(
    git(worktree, ['rev-list', '--max-parents=0', 'HEAD']),
    'root commit',
  ).trim();
}

export function cleanup(worktree: string, home: string, keep: boolean): void {
  if (keep) return;
  git(ROOT, ['worktree', 'remove', '--force', worktree]);
  rmSync(worktree, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
}

export function writeResult(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}
