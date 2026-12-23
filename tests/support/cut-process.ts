import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { WINDOWS } from '@gyblos/runtime/private-mode';

const MAX_STEPS = 80;
const WORKERS = 2;
const LINKS = ['yes', 'no'] as const;

export async function withHome(run: (home: string) => Promise<void>) {
  const home = await realpath(
    await mkdtemp(join(tmpdir(), 'gyblos-lock-crash-')),
  );
  try {
    await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

export const support = (name: string, ...input: string[]) =>
  spawn(
    process.execPath,
    ['--import', 'tsx', join(import.meta.dirname, name), ...input],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );

function cutAt(holder: string, home: string, step: number, links: boolean) {
  return new Promise<boolean>((resolve, reject) => {
    const child = support(
      'process-lock-cut.ts',
      holder,
      home,
      String(step),
      LINKS[links ? 0 : 1],
    );
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code, signal) => {
      const said = output.trim();
      const killed = signal === 'SIGKILL' || (WINDOWS && code === 1);
      if (killed && ['cut', 'held'].includes(said)) resolve(said === 'held');
      else reject(new Error(`the cut process ended by itself at ${step}`));
    });
  });
}

export async function eachCut(
  holder: string,
  {
    prepare = async () => {},
    check,
    links = true,
  }: {
    prepare?: (home: string) => Promise<void>;
    check: (home: string, step: number) => Promise<void>;
    links?: boolean;
  },
) {
  let finishedAt = MAX_STEPS;
  let next = 1;
  let checked = Promise.resolve();
  const worker = async () => {
    while (next < finishedAt) {
      const step = next;
      next += 1;
      await withHome(async (home) => {
        await prepare(home);
        if (await cutAt(holder, home, step, links))
          finishedAt = Math.min(finishedAt, step);
        checked = checked.then(() => check(home, step));
        await checked;
      });
    }
  };
  await Promise.all(Array.from({ length: WORKERS }, worker));
  assert.ok(finishedAt > 1 && finishedAt < MAX_STEPS);
}
