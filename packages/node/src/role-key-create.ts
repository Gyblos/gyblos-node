import { link, lstat, open, readdir, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { FILE_MODES, ROLE_FILES } from '@gyblos/config';
import { NO_HARD_LINK_CODES } from '@gyblos/runtime/constants';
import {
  acquireProcessLock,
  emptyFileAbandoned,
  PRIVATE_TEMPORARY_SUFFIX,
  privateTemporaryPath,
} from '@gyblos/runtime/private-file';
import { WINDOWS } from '@gyblos/runtime/private-mode';

const errorCode = (error: unknown) =>
  error instanceof Error && 'code' in error ? String(error.code) : '';

const present = (path: string) =>
  lstat(path).catch((error: unknown) => {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  });

async function writeKey(path: string, text: string) {
  const file = await open(path, 'wx', FILE_MODES.privateFile);
  try {
    await file.writeFile(text);
    await file.sync();
  } finally {
    await file.close();
  }
}

async function syncFolder(path: string) {
  if (WINDOWS) return;
  const folder = await open(path, 'r');
  try {
    await folder.sync();
  } finally {
    await folder.close();
  }
}

async function publishKey(staged: string, path: string, text: string) {
  try {
    await link(staged, path).catch(async (error: unknown) => {
      if (!NO_HARD_LINK_CODES.has(errorCode(error))) throw error;
      await unlink(staged);
      await writeKey(path, text);
    });
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
  }
}

async function replaceEmptyKey(staged: string, path: string) {
  const lock = await acquireProcessLock(
    join(dirname(path), ROLE_FILES.keyRepairLock),
  );
  try {
    const found = await lstat(path);
    if (await emptyFileAbandoned(path, found)) await rename(staged, path);
  } finally {
    await lock.release();
  }
}

async function removeStagedNames(path: string) {
  const key = await lstat(path);
  if (key.nlink === 1) return;
  const prefix = `${basename(path)}.`;
  for (const name of await readdir(dirname(path))) {
    if (!name.startsWith(prefix) || !PRIVATE_TEMPORARY_SUFFIX.test(name))
      continue;
    const staged = join(dirname(path), name);
    const info = await present(staged);
    if (info?.dev === key.dev && info.ino === key.ino)
      await unlink(staged).catch(() => {});
  }
}

export async function ensureRoleKey(
  path: string,
  create: () => Iterable<number>,
) {
  const found = await present(path);
  if (!found || found.size === 0) {
    const staged = privateTemporaryPath(path);
    try {
      const text = JSON.stringify([...create()]);
      await writeKey(staged, text);
      if (found) await replaceEmptyKey(staged, path);
      else await publishKey(staged, path, text);
      await syncFolder(dirname(path)).catch(() => {});
    } finally {
      await unlink(staged).catch(() => {});
    }
  }
  await removeStagedNames(path);
}
