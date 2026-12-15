// Serializes independent library instances and publishes only protected selection metadata.
import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, join } from 'node:path';

import {
  DESKTOP_WALLET_LIBRARY,
  desktopWalletLibraryPaths,
  desktopWalletLibraryTemporary,
} from '@gyblos/config/home-desktop';
import { withDiagnosticCleanup } from '@gyblos/runtime/diagnostic-cleanup';

import { readBackupFile, writeBackupFile } from './backup-files';
import {
  WALLET,
  WALLET_DIAGNOSTIC_CODES,
  WALLET_DIAGNOSTIC_PHASES,
  WALLET_LIBRARY,
  WALLET_LIBRARY_ERROR,
} from './constants';
import type { WalletReport } from './diagnostics';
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
type Retirement = 'absent' | 'busy' | 'removed';

const holds = new Map<string, number>();

function hold(path: string) {
  holds.set(path, (holds.get(path) ?? 0) + 1);
}
function unhold(path: string) {
  const count = (holds.get(path) ?? 0) - 1;
  if (count > 0) holds.set(path, count);
  else holds.delete(path);
}
function cleanupFailed(report: WalletReport | undefined) {
  return () =>
    report?.(
      WALLET_DIAGNOSTIC_PHASES.CLEANUP,
      WALLET_DIAGNOSTIC_CODES.LOCK_CLEANUP_FAILED,
    );
}
function invalidOwner(report: WalletReport | undefined): 'invalid' {
  report?.(
    WALLET_DIAGNOSTIC_PHASES.LOCK,
    WALLET_DIAGNOSTIC_CODES.LOCK_OWNER_INVALID,
  );
  return 'invalid';
}
async function readOwnerRecord(record: string): Promise<OwnerRecord> {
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
async function ownerRecord(
  record: string,
  report?: WalletReport,
): Promise<OwnerRecord> {
  const owner = await readOwnerRecord(record);
  return owner === 'invalid' ? invalidOwner(report) : owner;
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
async function isStale(
  directory: Stats,
  record: string,
  path: string,
  report?: WalletReport,
) {
  const owner = await ownerRecord(record, report);
  if (owner === 'absent')
    return (
      Date.now() - directory.mtimeMs >= WALLET_LIBRARY.LEGACY_LOCK_GRACE_MS
    );
  if (owner === 'invalid') return false;
  if (owner.pid === process.pid) return !holds.has(path);
  return !processAlive(owner.pid);
}
async function takeStale(
  path: string,
  record: string,
  report?: WalletReport,
): Promise<Retirement> {
  let observed: Stats;
  try {
    observed = await lstat(path);
  } catch (error) {
    if (isMissing(error)) return 'absent';
    throw error;
  }
  if (
    !observed.isDirectory() ||
    !(await isStale(observed, record, path, report))
  )
    return 'busy';
  return retire(path, observed, report);
}
export async function isLibraryDebris(path: string) {
  try {
    if (!(await lstat(path)).isDirectory()) return false;
    const names = await readdir(path);
    if (names.length === 0) return true;
    if (names.length !== 1 || names[0] !== DESKTOP_WALLET_LIBRARY.LOCK_OWNER)
      return false;
    return (
      await lstat(join(path, DESKTOP_WALLET_LIBRARY.LOCK_OWNER))
    ).isFile();
  } catch (error) {
    if (isMissing(error)) return true;
    throw error;
  }
}
export async function isAbandonedLibraryEntry(path: string) {
  try {
    if (!(await isLibraryDebris(path))) return false;
    const directory = await lstat(path);
    if (
      basename(path) !== DESKTOP_WALLET_LIBRARY.LOCK &&
      (await readdir(path)).length === 0
    )
      return true;
    return await isStale(
      directory,
      join(path, DESKTOP_WALLET_LIBRARY.LOCK_OWNER),
      path,
    );
  } catch (error) {
    if (isMissing(error)) return true;
    throw error;
  }
}
async function retire(
  path: string,
  observed: Stats,
  report?: WalletReport,
): Promise<Retirement> {
  if (!(await isLibraryDebris(path))) return 'busy';
  const quarantine = desktopWalletLibraryTemporary(
    path,
    DESKTOP_WALLET_LIBRARY.RETIRED,
    randomUUID(),
  );
  try {
    await rename(path, quarantine);
  } catch (error) {
    if (isMissing(error)) return 'absent';
    throw error;
  }
  const moved = await lstat(quarantine);
  if (
    moved.dev !== observed.dev ||
    moved.ino !== observed.ino ||
    !(await isLibraryDebris(quarantine))
  ) {
    await rename(quarantine, path);
    return 'busy';
  }
  await rm(quarantine, { recursive: true, force: true }).catch(
    cleanupFailed(report),
  );
  return 'removed';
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
async function publish(
  path: string,
  report?: WalletReport,
): Promise<Stats | undefined> {
  if (await occupied(path)) return undefined;
  const staging = desktopWalletLibraryTemporary(
    path,
    DESKTOP_WALLET_LIBRARY.STAGING,
    randomUUID(),
  );
  await mkdir(staging, { mode: WALLET.PRIVATE_DIRECTORY });
  try {
    await writeFile(
      join(staging, DESKTOP_WALLET_LIBRARY.LOCK_OWNER),
      String(process.pid),
      { flag: 'wx', mode: WALLET.PRIVATE_FILE },
    );
    hold(path);
    try {
      await rename(staging, path);
      return await lstat(path);
    } catch (error) {
      unhold(path);
      throw error;
    }
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(
      cleanupFailed(report),
    );
    if (contested(error)) return undefined;
    throw error;
  }
}
async function claimReclaim(paths: LockPaths, report?: WalletReport) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const claim = await publish(paths.reclaim, report);
    if (claim) return claim;
    if ((await takeStale(paths.reclaim, paths.reclaimOwner, report)) === 'busy')
      return undefined;
  }
  return undefined;
}
async function releaseReclaim(
  paths: LockPaths,
  claim: Stats,
  report?: WalletReport,
) {
  if ((await retire(paths.reclaim, claim, report)) !== 'removed')
    throw new WalletLibraryError(WALLET_LIBRARY_ERROR.RECOVERY_REQUIRED);
}
async function withReclaim<T>(
  paths: LockPaths,
  body: () => Promise<T>,
  report?: WalletReport,
) {
  const claim = await claimReclaim(paths, report);
  if (!claim) throw new WalletLibraryError(WALLET_LIBRARY_ERROR.BUSY);
  try {
    return await withDiagnosticCleanup(
      body,
      () => releaseReclaim(paths, claim, report),
      cleanupFailed(report),
    );
  } finally {
    unhold(paths.reclaim);
  }
}
async function acquireLock(paths: LockPaths, report?: WalletReport) {
  const state: { lock?: Stats } = {};
  try {
    return await withReclaim(
      paths,
      async () => {
        let lock = await publish(paths.lock, report);
        if (!lock) {
          if ((await takeStale(paths.lock, paths.lockOwner, report)) === 'busy')
            throw new WalletLibraryError(WALLET_LIBRARY_ERROR.BUSY);
          lock = await publish(paths.lock, report);
          if (!lock) throw new WalletLibraryError(WALLET_LIBRARY_ERROR.BUSY);
        }
        state.lock = lock;
        return lock;
      },
      report,
    );
  } catch (error) {
    if (state.lock) unhold(paths.lock);
    throw error;
  }
}
async function releaseLock(
  paths: LockPaths,
  reserved: Stats,
  report?: WalletReport,
) {
  await checkWalletRoot(paths.lock);
  const owner = await ownerRecord(paths.lockOwner, report);
  if (
    typeof owner === 'string' ||
    owner.pid !== process.pid ||
    (await retire(paths.lock, reserved, report)) !== 'removed'
  )
    throw new WalletLibraryError(WALLET_LIBRARY_ERROR.RECOVERY_REQUIRED);
}
export async function withLibraryLock<T>(
  root: string,
  operation: () => Promise<T>,
  report?: WalletReport,
) {
  await checkWalletRoot(root);
  const paths = desktopWalletLibraryPaths(await realpath(root));
  const reserved = await acquireLock(paths, report);
  try {
    return await withDiagnosticCleanup(
      operation,
      () => releaseLock(paths, reserved, report),
      cleanupFailed(report),
    );
  } finally {
    unhold(paths.lock);
  }
}
