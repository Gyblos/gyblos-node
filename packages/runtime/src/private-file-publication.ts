import { constants } from 'node:fs';
import { lstat, open, readdir, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { PRIVATE_FILE_PUBLICATION } from './constants';
import {
  checkPrivatePaymentPaths,
  PRIVATE_TEMPORARY_SUFFIX,
  PrivateFileError,
  type PaymentPaths,
  type ProcessLock,
} from './private-file';
import { WINDOWS } from './private-mode';

async function named(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return undefined;
    throw error;
  }
}

export async function publishedTwice(path: string) {
  const info = await named(path);
  return info?.isFile() && info.nlink === PRIVATE_FILE_PUBLICATION.links
    ? info
    : undefined;
}

async function twoNames(path: string, temporary: string) {
  const journal = await publishedTwice(path);
  const left = await publishedTwice(temporary);
  return (
    journal !== undefined &&
    left !== undefined &&
    journal.dev === left.dev &&
    journal.ino === left.ino
  );
}

async function ownTemporary(path: string, own: RegExp) {
  const name = basename(path);
  for (const entry of await readdir(dirname(path))) {
    if (!entry.startsWith(name)) continue;
    const suffix = own.exec(entry.slice(name.length));
    const temporary = join(dirname(path), entry);
    if (suffix?.index === 0 && (await twoNames(path, temporary)))
      return temporary;
  }
  return undefined;
}

async function finish(
  { state, ...paths }: PaymentPaths & { state: string },
  lock: ProcessLock,
  own: RegExp,
) {
  if (!(await publishedTwice(state))) return;
  if (!(await checkPrivatePaymentPaths(paths))) return;
  const temporary = await ownTemporary(state, own);
  if (temporary === undefined) return;
  const parent = await open(
    dirname(state),
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    await lock.verify();
    if (!(await twoNames(state, temporary))) return;
    await unlink(temporary);
    if (!WINDOWS) await parent.sync();
  } finally {
    await parent.close();
  }
}

export async function finishPrivatePublication(
  paths: PaymentPaths & { state: string },
  lock: ProcessLock,
  own: RegExp = PRIVATE_TEMPORARY_SUFFIX,
): Promise<void> {
  try {
    await finish(paths, lock, own);
  } catch {
    throw new PrivateFileError();
  }
}
