import { execFile } from 'node:child_process';
import { constants, type Stats } from 'node:fs';
import { open, readdir, stat, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { PROCESS_LOCK } from './constants';

export interface HolderTools {
  platform: NodeJS.Platform;
  run: (file: string, args: readonly string[]) => Promise<string>;
  open: (path: string, flags: number) => Promise<FileHandle>;
}

const execute = promisify(execFile);
const hostTools: HolderTools = {
  platform: process.platform,
  open,
  run: async (file, args) =>
    (
      await execute(file, args, {
        encoding: 'utf8',
        timeout: PROCESS_LOCK.holderCheckMs,
      })
    ).stdout,
};

async function macHolders(path: string, tools: HolderTools) {
  const output = await tools.run('/usr/sbin/lsof', [
    '-w',
    '-F',
    'p',
    '--',
    path,
  ]);
  return output
    .split('\n')
    .filter((line) => line.startsWith('p'))
    .map((line) => Number(line.slice(1)));
}

async function linuxHolders(info: Stats) {
  const holders: number[] = [];
  for (const name of await readdir('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    const directory = join('/proc', name, 'fd');
    for (const descriptor of await readdir(directory).catch(() => [])) {
      const opened = await stat(join(directory, descriptor)).catch(
        () => undefined,
      );
      if (opened?.dev === info.dev && opened.ino === info.ino)
        holders.push(Number(name));
    }
  }
  return holders;
}

async function windowsUnused(path: string, tools: HolderTools) {
  const exclusive = await tools.open(
    path,
    constants.O_RDONLY | PROCESS_LOCK.windowsExclusiveOpen,
  );
  try {
    const second = await tools.open(path, constants.O_RDONLY);
    await second.close();
    return false;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EBUSY';
  } finally {
    await exclusive.close();
  }
}

export async function openOnlyHere(
  path: string,
  info: Stats,
  tools: HolderTools = hostTools,
): Promise<boolean> {
  try {
    if (tools.platform === 'win32') return await windowsUnused(path, tools);
    const file = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const holders =
        tools.platform === 'darwin'
          ? await macHolders(path, tools)
          : await linuxHolders(info);
      return holders.length > 0 && holders.every((pid) => pid === process.pid);
    } finally {
      await file.close();
    }
  } catch {
    return false;
  }
}
