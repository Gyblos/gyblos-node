import { spawnSync } from 'node:child_process';
import { utimes, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';

import { FILE_MODES } from '@gyblos/config';
import { PROCESS_LOCK } from '@gyblos/runtime/constants';

export async function leaveLock(path: string, text: string, ageMs = 0) {
  await writeFile(path, text, { mode: FILE_MODES.privateFile });
  const time = new Date(Date.now() - ageMs);
  await utimes(path, time, time);
}
export const leaveOldLock = (path: string, text = '') =>
  leaveLock(path, text, PROCESS_LOCK.emptyGraceMs + 1_000);

export const deadOwner = () =>
  JSON.stringify({
    pid: spawnSync(process.execPath, ['-e', '']).pid,
    host: hostname(),
  });

export const otherHostOwner = JSON.stringify({ pid: 1, host: 'another-host' });

export const abandonedLocks = () => [
  { name: 'empty', leave: (path: string) => leaveOldLock(path) },
  {
    name: 'of a process that ended',
    leave: (path: string) => leaveLock(path, deadOwner()),
  },
];
