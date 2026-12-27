import { createInterface } from 'node:readline';

import { support } from './cut-process';

export interface LockStop {
  call: 'lstat' | 'rename';
  suffix: string;
  after: number;
  error?: string;
}

export function pausedLock(path: string, ...stops: LockStop[]) {
  const child = support('process-lock-paused.ts', path, JSON.stringify(stops));
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  const next = async () => String((await lines.next()).value);
  return {
    next,
    resume() {
      child.stdin.write('go\n');
      return next();
    },
    async stop() {
      const closed = new Promise((resolve) => child.once('close', resolve));
      child.kill('SIGKILL');
      await closed;
    },
  };
}
