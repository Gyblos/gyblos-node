// Serializes independent library instances and publishes only protected selection metadata.
import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';

import {
  DESKTOP_WALLET_LIBRARY,
  desktopWalletLibraryPaths,
} from '@gyblos/config/home-desktop';

import { readBackupFile, writeBackupFile } from './backup-files';
import { WALLET, WALLET_LIBRARY, WALLET_LIBRARY_ERROR } from './constants';
import { checkWalletRoot, isMissing, syncWalletDirectory } from './files';
import { checkLibraryCancellation, WalletLibraryError } from './library-error';

export async function libraryExists(root: string) {
  try {
    await checkWalletRoot(desktopWalletLibraryPaths(root).directory);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}
export async function libraryAddresses(root: string) {
  const path = desktopWalletLibraryPaths(root).directory;
  await checkWalletRoot(path);
  const entries = await readdir(path);
  const names = entries.filter(
    (name) =>
      name !== DESKTOP_WALLET_LIBRARY.ACTIVE &&
      name !== DESKTOP_WALLET_LIBRARY.PENDING,
  );
  if (names.length >= WALLET_LIBRARY.MAX_IDENTITIES)
    throw new WalletLibraryError(WALLET_LIBRARY_ERROR.RECOVERY_REQUIRED);
  for (const name of names)
    await checkWalletRoot(desktopWalletLibraryPaths(root, name).identityRoot);
  return names.sort();
}
export async function readSelection(root: string) {
  const paths = desktopWalletLibraryPaths(root);
  await checkWalletRoot(paths.directory);
  const metadata = await lstat(paths.active);
  if (
    metadata.size > WALLET_LIBRARY.MAX_ACTIVE_BYTES ||
    metadata.nlink !== 1 ||
    (process.platform !== 'win32' &&
      ((metadata.mode & WALLET.PERMISSION_MASK) !== WALLET.PRIVATE_FILE ||
        metadata.uid !== process.getuid?.()))
  )
    throw new WalletLibraryError(WALLET_LIBRARY_ERROR.RECOVERY_REQUIRED);
  return readBackupFile(paths.active);
}
export async function publishSelection(
  root: string,
  bytes: Buffer,
  signal?: AbortSignal,
) {
  const paths = desktopWalletLibraryPaths(root);
  await checkWalletRoot(paths.directory);
  const reserved = await lstat(paths.directory);
  await writeBackupFile(paths.pending, bytes);
  const current = await lstat(paths.directory);
  await checkWalletRoot(paths.directory);
  if (current.dev !== reserved.dev || current.ino !== reserved.ino)
    throw new WalletLibraryError(WALLET_LIBRARY_ERROR.RECOVERY_REQUIRED);
  checkLibraryCancellation(signal);
  await rename(paths.pending, paths.active);
  await syncWalletDirectory(paths.directory);
}

type LockPaths = ReturnType<typeof desktopWalletLibraryPaths>;
type OwnerRecord = { pid: number } | 'absent' | 'invalid';
type Takeover = 'absent' | 'busy' | 'removed';

async function ownerRecord(record: string): Promise<OwnerRecord> {
  try {
    const metadata = await lstat(record);
    if (
      !metadata.isFile() ||
      metadata.size > WALLET_LIBRARY.OWNER_RECORD_MAX_BYTES
    )
      return 'invalid';
    if (metadata.size === 0) return 'absent';
    const text = await readFile(record, 'utf8');
    return /^[1-9]\d{0,9}$/.test(text) ? { pid: Number(text) } : 'invalid';
  } catch (error) {
    return isMissing(error) ? 'absent' : 'invalid';
  }
}
function processAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(
      error instanceof Error &&
      'code' in error &&
      error.code === 'ESRCH'
    );
  }
}
async function isStale(directory: Stats, record: string) {
  const owner = await ownerRecord(record);
  if (owner === 'absent')
    return (
      Date.now() - directory.mtimeMs >= WALLET_LIBRARY.LEGACY_LOCK_GRACE_MS
    );
  if (owner === 'invalid') return false;
  return !processAlive(owner.pid);
}
async function takeStale(path: string, record: string): Promise<Takeover> {
  let observed: Stats;
  try {
    observed = await lstat(path);
  } catch (error) {
    if (isMissing(error)) return 'absent';
    throw error;
  }
  if (!observed.isDirectory() || !(await isStale(observed, record)))
    return 'busy';
  return (await retire(path, observed)) ? 'removed' : 'busy';
}
async function retire(path: string, observed: Stats) {
  const quarantine = `${path}.retired-${randomUUID()}`;
  await rename(path, quarantine);
  const moved = await lstat(quarantine);
  if (moved.dev !== observed.dev || moved.ino !== observed.ino) {
    await rename(quarantine, path);
    return false;
  }
  await rm(quarantine, { recursive: true, force: true });
  return true;
}
async function occupied(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}
function contested(error: unknown) {
  return (
    error instanceof Error &&
    'code' in error &&
    ['EEXIST', 'ENOTEMPTY', 'ENOTDIR'].includes(String(error.code))
  );
}
async function publish(path: string) {
  if (await occupied(path)) return false;
  const staging = `${path}.staging-${randomUUID()}`;
  await mkdir(staging, { mode: WALLET.PRIVATE_DIRECTORY });
  try {
    await writeFile(
      join(staging, DESKTOP_WALLET_LIBRARY.LOCK_OWNER),
      String(process.pid),
      { flag: 'wx', mode: WALLET.PRIVATE_FILE },
    );
    await rename(staging, path);
    return true;
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    if (contested(error)) return false;
    throw error;
  }
}
async function claimReclaim(paths: LockPaths) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (await publish(paths.reclaim)) return true;
    if ((await takeStale(paths.reclaim, paths.reclaimOwner)) === 'busy')
      return false;
  }
  return false;
}
async function releaseReclaim(paths: LockPaths) {
  const quarantine = `${paths.reclaim}.released-${randomUUID()}`;
  await rename(paths.reclaim, quarantine);
  await rm(quarantine, { recursive: true, force: true });
}
async function reclaimStaleLock(paths: LockPaths) {
  if (!(await claimReclaim(paths))) return false;
  try {
    return (await takeStale(paths.lock, paths.lockOwner)) !== 'busy';
  } finally {
    await releaseReclaim(paths);
  }
}
async function acquireLock(paths: LockPaths) {
  if (await publish(paths.lock)) return;
  if (!(await reclaimStaleLock(paths)) || !(await publish(paths.lock)))
    throw new WalletLibraryError(WALLET_LIBRARY_ERROR.BUSY);
}
async function releaseLock(paths: LockPaths, reserved: Stats) {
  await checkWalletRoot(paths.lock);
  const owner = await ownerRecord(paths.lockOwner);
  if (
    typeof owner === 'string' ||
    owner.pid !== process.pid ||
    !(await retire(paths.lock, reserved))
  )
    throw new WalletLibraryError(WALLET_LIBRARY_ERROR.RECOVERY_REQUIRED);
}
export async function withLibraryLock<T>(
  root: string,
  operation: () => Promise<T>,
) {
  await checkWalletRoot(root);
  const paths = desktopWalletLibraryPaths(root);
  await acquireLock(paths);
  const reserved = await lstat(paths.lock);
  try {
    return await operation();
  } finally {
    await releaseLock(paths, reserved);
  }
}
