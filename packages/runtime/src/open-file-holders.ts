import { execFile } from 'node:child_process';
import { constants, type Stats } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { PROCESS_LOCK } from './constants';
import { windowsPowerShell } from './windows-acl';

const EXCLUSIVE_OPEN = `$ErrorActionPreference = 'Stop'
[System.IO.File]::Open($env:GYBLOS_LOCK_PATH, 'Open', 'Read', 'None').Close()
'unused'`;

export interface HolderTools {
  platform: NodeJS.Platform;
  run: (
    file: string,
    args: readonly string[],
    environment?: Readonly<Record<string, string>>,
  ) => Promise<string>;
}

const execute = promisify(execFile);
const hostTools: HolderTools = {
  platform: process.platform,
  run: async (file, args, environment = {}) =>
    (
      await execute(file, args, {
        windowsHide: true,
        encoding: 'utf8',
        timeout: PROCESS_LOCK.holderCheckMs,
        env: { ...process.env, ...environment },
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
  const output = await tools.run(
    windowsPowerShell(),
    ['-NoProfile', '-NonInteractive', '-Command', EXCLUSIVE_OPEN],
    { GYBLOS_LOCK_PATH: path, PSModulePath: '' },
  );
  return output.trim() === 'unused';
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
