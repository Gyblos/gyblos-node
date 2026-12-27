import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_E2E } from './cli-e2e-constants';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MEMORY = new URL('./cli-e2e-memory-hook.ts', import.meta.url).href;

export interface CliE2eOutcome {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

export function cliE2eEnvironment(
  values: Readonly<Record<string, string>>,
): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR,
    SystemRoot: process.env.SystemRoot,
    ...values,
  };
}

export function cliE2eStart(
  args: readonly string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    answers?: readonly string[];
    root?: string;
    desktop?: boolean;
  },
) {
  const child = options.desktop
    ? 'tests/support/cli-e2e-desktop-child.ts'
    : 'tests/support/cli-e2e-child.ts';
  return cliE2eProcess(
    process.execPath,
    [
      '--import',
      import.meta.resolve('tsx'),
      ...(options.root && args[0] === P2P_ROLES.SELLER
        ? ['--import', MEMORY]
        : []),
      join(options.root || ROOT, child),
      ...args,
    ],
    options,
  );
}

export function cliE2eProcess(
  program: string,
  args: readonly string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    answers?: readonly string[];
  },
) {
  const child = spawn(program, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  const collect = (append: (text: string) => void) => (part: Buffer) => {
    if (stdout.length + stderr.length > CLI_E2E.outputBytes) {
      child.kill('SIGKILL');
      return;
    }
    append(part.toString('utf8'));
  };
  const pending = [...(options.answers ?? [])];
  const answer = (text: string) => {
    if (!text.endsWith(': ')) return;
    const next = pending.shift();
    if (next === undefined) return;
    child.stdin.write(next + '\n');
    if (!pending.length) child.stdin.end();
  };
  child.stdout.on(
    'data',
    collect((text) => {
      stdout += text;
      answer(stdout);
    }),
  );
  child.stderr.on(
    'data',
    collect((text) => {
      stderr += text;
      answer(stderr);
    }),
  );
  if (options.answers?.length === 0) child.stdin.end();
  const exited = once(child, 'exit').then(
    ([code, signal]: unknown[]): CliE2eOutcome => ({
      code: typeof code === 'number' ? code : null,
      signal: typeof signal === 'string' ? (signal as NodeJS.Signals) : null,
      stdout,
      stderr,
    }),
  );
  let finished: CliE2eOutcome | undefined;
  void exited.then((outcome) => (finished = outcome));
  return {
    child,
    exited,
    stdout: () => stdout,
    stderr: () => stderr,
    finished: () => finished,
    async stop(signal: NodeJS.Signals = 'SIGINT') {
      if (!finished) child.kill(signal);
      const timer = setTimeout(() => child.kill('SIGKILL'), CLI_E2E.killMs);
      try {
        return await exited;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
export type CliE2eProcess = ReturnType<typeof cliE2eStart>;

export async function cliE2eRun(
  args: readonly string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    answers?: readonly string[];
    root?: string;
    timeoutMs?: number;
  },
) {
  return cliE2eOutcome(
    cliE2eStart(args, { ...options, answers: options.answers ?? [] }),
    options.timeoutMs,
  );
}

export async function cliE2eOutcome(
  started: CliE2eProcess,
  timeoutMs: number = CLI_E2E.stepMs,
) {
  const timer = setTimeout(() => started.child.kill('SIGKILL'), timeoutMs);
  try {
    const outcome = await started.exited;
    assert.notEqual(outcome.signal, 'SIGKILL', 'CLI step timed out');
    return outcome;
  } finally {
    clearTimeout(timer);
  }
}

export async function cliE2eSucceeds(...step: Parameters<typeof cliE2eRun>) {
  const outcome = await cliE2eRun(...step);
  assert.equal(outcome.code, 0, outcome.stderr);
}
