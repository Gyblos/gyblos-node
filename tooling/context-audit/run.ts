import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  check,
  cleanup,
  copyFixture,
  diffOf,
  git,
  hiddenTests,
  installModules,
  must,
  prepare,
  stateCommit,
  surfaceWorktree,
  worktreeFor,
  writeResult,
} from './common';
import { MAX_BUFFER_BYTES } from './constants';
import { machineScore, type RunResult } from './score';
import type { TaskDefinition } from './tasks';

export interface GradeArgs {
  worktree: string;
  condition: 'A' | 'B' | 'C';
  replicate: number;
  model: string;
  out: string;
  force: boolean;
}

export interface SetupArgs {
  condition: 'A' | 'B' | 'C';
  replicate: number;
  out: string;
  setB: string;
}

export interface RunArgs {
  task?: string;
  condition: 'A' | 'B' | 'C';
  replicate: number;
  out: string;
  agent: string;
  model: string;
  keep: boolean;
  setB: string;
  force: boolean;
}

const STRIPPED_ENV = [
  'GYBLOS_API_KEY',
  'GYBLOS_RELAY_TOKEN',
  'GYBLOS_RPC_URL',
  'GYBLOS_SELLER_URL',
];

function agentEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GYBLOS_HOME: home,
    GYBLOS_LAB_HOME: home,
  };
  for (const key of STRIPPED_ENV) delete env[key];
  return env;
}

function runAgent(
  task: TaskDefinition,
  worktree: string,
  home: string,
  args: RunArgs,
  transcriptPath: string,
): void {
  const prompt = readFileSync(task.prompt, 'utf8');
  const agent = spawnSync('sh', ['-c', args.agent], {
    cwd: worktree,
    input: prompt,
    encoding: 'utf8',
    timeout: task.timeoutMs,
    env: agentEnv(home),
    maxBuffer: MAX_BUFFER_BYTES,
  });
  writeFileSync(transcriptPath, `${agent.stdout ?? ''}\n${agent.stderr ?? ''}`);
}

export function runTask(task: TaskDefinition, args: RunArgs): void {
  const out = resolve(args.out);
  mkdirSync(out, { recursive: true });
  const home = mkdtempSync(join(tmpdir(), 'context-audit-home-'));
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const stem = `${task.id}-${args.condition}-${args.replicate}`;
  const transcriptPath = join(out, `${stem}.log`);
  const resultPath = join(out, `${stem}.json`);
  if (existsSync(resultPath) && !args.force)
    throw new Error(`${resultPath} exists; pass --force to overwrite`);
  const prepared = prepare(task, args.condition, args.setB);
  const worktree = prepared.worktree;
  try {
    runAgent(task, worktree, home, args, transcriptPath);
    const diff = diffOf(worktree, prepared.stateSha);
    const hidden = hiddenTests(worktree, task, home);
    const typecheck = check(worktree, 'typecheck', home);
    const lint = check(worktree, 'lint', home);
    const boundaries = check(worktree, 'boundaries', home);
    const result: RunResult = {
      task: task.id,
      condition: args.condition,
      replicate: args.replicate,
      base: task.base,
      stateSha: prepared.stateSha,
      agent: args.agent,
      model: args.model,
      startedAt,
      endedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      hidden: {
        total: hidden.tests.length,
        passed: hidden.tests.filter((test) => test.ok).length,
        tests: hidden.tests,
      },
      checks: { typecheck, lint, boundaries },
      diff: {
        files: diff.files,
        insertions: diff.insertions,
        deletions: diff.deletions,
        bytes: diff.bytes,
        paths: diff.paths,
        changed: diff.changed,
        ignored: diff.ignored,
        forbidden: diff.forbidden,
      },
      transcript: transcriptPath,
      diffFile: `${resultPath}.diff`,
    };
    writeFileSync(`${resultPath}.diff`, diff.patch);
    writeResult(resultPath, result);
    console.log(
      JSON.stringify(
        {
          resultPath,
          score: machineScore(result, task.allowedPaths),
        },
        null,
        2,
      ),
    );
  } finally {
    cleanup(worktree, home, args.keep);
  }
}

export function verifyTask(task: TaskDefinition): void {
  const worktree = worktreeFor(task);
  const home = mkdtempSync(join(tmpdir(), 'context-audit-home-'));
  try {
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
    installModules(worktree);
    const before = hiddenTests(worktree, task, home);
    must(
      git(
        worktree,
        ['apply', '--whitespace=nowarn'],
        readFileSync(task.referencePatch, 'utf8'),
      ),
      'reference patch',
    );
    const after = hiddenTests(worktree, task, home);
    const red = {
      total: before.tests.length,
      passed: before.tests.filter((test) => test.ok).length,
    };
    const green = {
      total: after.tests.length,
      passed: after.tests.filter((test) => test.ok).length,
    };
    const ok =
      red.total > 0 && red.passed < red.total && green.passed === green.total;
    console.log(JSON.stringify({ task: task.id, red, green, ok }, null, 2));
    if (!ok) process.exitCode = 1;
  } finally {
    cleanup(worktree, home, false);
  }
}

export function setupTask(task: TaskDefinition, args: SetupArgs): void {
  const dir = join(
    resolve(args.out),
    `${task.id}-${args.condition}-${args.replicate}`,
  );
  const prepared = surfaceWorktree(task, args.condition, args.setB, dir);
  console.log(
    JSON.stringify({
      task: task.id,
      condition: args.condition,
      replicate: args.replicate,
      worktree: prepared.worktree,
      prompt: task.prompt,
      stateSha: prepared.stateSha,
    }),
  );
}

export function gradeTask(task: TaskDefinition, args: GradeArgs): void {
  const worktree = resolve(args.worktree);
  const out = resolve(args.out);
  mkdirSync(out, { recursive: true });
  const stem = `${task.id}-${args.condition}-${args.replicate}`;
  const transcriptPath = join(out, `${stem}.log`);
  const resultPath = join(out, `${stem}.json`);
  if (existsSync(resultPath) && !args.force)
    throw new Error(`${resultPath} exists; pass --force to overwrite`);
  const stateSha = stateCommit(worktree);
  const home = mkdtempSync(join(tmpdir(), 'context-audit-home-'));
  const startedAt = new Date().toISOString();
  const started = Date.now();
  try {
    const diff = diffOf(worktree, stateSha);
    const hidden = hiddenTests(worktree, task, home);
    const typecheck = check(worktree, 'typecheck', home, stateSha);
    const lint = check(worktree, 'lint', home, stateSha);
    const boundaries = check(worktree, 'boundaries', home, stateSha);
    if (!existsSync(transcriptPath)) writeFileSync(transcriptPath, '');
    const result: RunResult = {
      task: task.id,
      condition: args.condition,
      replicate: args.replicate,
      base: task.base,
      stateSha,
      agent: 'thread',
      model: args.model,
      startedAt,
      endedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      hidden: {
        total: hidden.tests.length,
        passed: hidden.tests.filter((test) => test.ok).length,
        tests: hidden.tests,
      },
      checks: { typecheck, lint, boundaries },
      diff: {
        files: diff.files,
        insertions: diff.insertions,
        deletions: diff.deletions,
        bytes: diff.bytes,
        paths: diff.paths,
        changed: diff.changed,
        ignored: diff.ignored,
        forbidden: diff.forbidden,
      },
      transcript: transcriptPath,
      diffFile: `${resultPath}.diff`,
    };
    writeFileSync(`${resultPath}.diff`, diff.patch);
    writeResult(resultPath, result);
    console.log(
      JSON.stringify(
        { resultPath, score: machineScore(result, task.allowedPaths) },
        null,
        2,
      ),
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
