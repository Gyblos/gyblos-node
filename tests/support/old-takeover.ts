import { lstat, open, readFile, rename, unlink } from 'node:fs/promises';
import { hostname } from 'node:os';

import { FILE_MODES } from '@gyblos/config';
import { PROCESS_LOCK } from '@gyblos/runtime/constants';

async function takeAsBeta19(path: string) {
  const guard = await open(
    path + PROCESS_LOCK.guardSuffix,
    'wx',
    FILE_MODES.privateFile,
  );
  try {
    const { pid } = JSON.parse(await readFile(path, 'utf8'));
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      await rename(path, `${path}.stale`);
      await unlink(`${path}.stale`);
    }
    const lock = await open(path, 'wx', FILE_MODES.privateFile);
    await lock.writeFile(
      JSON.stringify({ pid: process.pid, host: hostname() }),
    );
    await lock.close();
    return true;
  } finally {
    await guard.close();
    await unlink(path + PROCESS_LOCK.guardSuffix);
  }
}

export async function beta19Takes(path: string) {
  try {
    const taken = await takeAsBeta19(path);
    return taken ? (await lstat(path)).ino : undefined;
  } catch {
    return undefined;
  }
}
