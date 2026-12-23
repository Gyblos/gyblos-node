// Owner-only state files: directories created without symlinked components, bounded no-follow reads
// that refuse special files, atomic durable writes (temp, fsync, rename, directory fsync), and a
// process lock held for the owner's lifetime that only a dead owner on this host can lose. The lock
// assumes one host and one pid namespace with a stable hostname; a lock it cannot judge (another
// host, a file left unreadable by a crash mid-create) is refused until removed by hand.
// Every failure is PrivateFileError with a static code. On macOS fsync does not flush the drive
// cache (no F_FULLFSYNC from Node), so a power loss can still drop the last acknowledged write.
import { createHash, randomUUID } from 'node:crypto';
import { constants, realpathSync, type Stats } from 'node:fs';
import {
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readlink,
  rename,
  stat,
  unlink,
  type FileHandle,
} from 'node:fs/promises';
import { hostname } from 'node:os';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';

import { FILE_MODES } from '@gyblos/config';

import {
  NO_HARD_LINK_CODES,
  PRIVATE_FILE_CODES,
  PRIVATE_FILE_READ,
  PROCESS_LOCK,
} from './constants';
import {
  lockPlace,
  restartedSince,
  samePlace,
  type LockPlace,
} from './lock-place';
import { openOnlyHere } from './open-file-holders';
import { hasPrivateMode, WINDOWS } from './private-mode';
import {
  createWindowsPaymentDirectory,
  paymentPathsArePrivate,
} from './windows-acl';

export class PrivateFileError extends Error {
  readonly code = PRIVATE_FILE_CODES.UNAVAILABLE;
  constructor() {
    super(PRIVATE_FILE_CODES.UNAVAILABLE);
    this.name = 'PrivateFileError';
  }
}

function fail(): never {
  throw new PrivateFileError();
}

async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    return fail();
  }
}

function owned(info: Stats, mode: number) {
  if (!hasPrivateMode(info, mode)) fail();
}

const NEW_FILE =
  constants.O_CREAT |
  constants.O_EXCL |
  constants.O_WRONLY |
  constants.O_NOFOLLOW |
  constants.O_NONBLOCK;

async function privateDirectory(
  path: string,
  create: boolean,
  restrictWindows = false,
  stagingParent?: string,
  allowReadable = false,
): Promise<boolean> {
  return guarded(async () => {
    const absolute = resolve(path);
    let current = parse(absolute).root;
    for (const part of absolute
      .slice(current.length)
      .split(sep)
      .filter(Boolean)) {
      current = join(current, part);
      try {
        if (create) {
          if (restrictWindows && WINDOWS && current === absolute)
            await createWindowsPaymentDirectory(
              current,
              undefined,
              stagingParent,
            );
          else await mkdir(current, { mode: FILE_MODES.privateDirectory });
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      const info = await lstat(current).catch(
        (error: NodeJS.ErrnoException) => {
          if (!create && error.code === 'ENOENT') return undefined;
          throw error;
        },
      );
      if (!info) return false;
      // Only the system's own links (macOS /var, /tmp) are followed; any other link is refused.
      if (info.isSymbolicLink()) {
        // Windows reports uid 0 for every file, so no link is trusted there.
        if (info.uid !== 0 || WINDOWS || current === absolute) fail();
        if (!(await stat(current)).isDirectory()) fail();
        continue;
      }
      if (!info.isDirectory()) fail();
      if (current !== absolute) continue;
      if (allowReadable && !WINDOWS) {
        if (
          info.uid !== process.getuid?.() ||
          info.mode & (constants.S_IWGRP | constants.S_IWOTH)
        )
          fail();
      } else owned(info, FILE_MODES.privateDirectory);
    }
    return true;
  });
}
export async function ensureOwnerControlledDirectory(path: string) {
  if (resolve(path) === parse(resolve(path)).root) fail();
  await privateDirectory(path, true, true, undefined, true);
  if (WINDOWS && !(await paymentPathsArePrivate([path]))) fail();
}

export async function ensurePrivateDirectory(path: string): Promise<void> {
  await privateDirectory(path, true);
}
type PaymentPaths = {
  directory: string;
  paymentRoot?: string;
  state?: string;
  lock: string;
  scan?: string;
};
function paymentAncestors(paths: PaymentPaths): string[] {
  if (!paths.paymentRoot) return [];
  const container = dirname(paths.directory);
  if (resolve(paths.paymentRoot) !== dirname(container)) fail();
  return [paths.paymentRoot, container];
}
async function refuseExposedPaymentPaths(
  paths: PaymentPaths,
  ancestors: string[],
): Promise<void> {
  const existing = [...ancestors, paths.directory];
  for (const path of [paths.state, paths.lock, paths.scan]) {
    if (!path) continue;
    try {
      const info = await lstat(path);
      const links = path === paths.lock ? PROCESS_LOCK.maxLinks : 1;
      if (!info.isFile() || info.nlink > links) fail();
      existing.push(path);
    } catch (error) {
      if (!(
        error instanceof Error &&
        'code' in error &&
        error.code === 'ENOENT'
      ))
        fail();
    }
  }
  if (!(await paymentPathsArePrivate(existing))) fail();
}
// Only newly created payment folders are restricted. Existing exposed evidence is refused.
export async function ensurePrivatePaymentPaths(paths: PaymentPaths) {
  if (!WINDOWS) return ensurePrivateDirectory(paths.directory);
  const ancestors = paymentAncestors(paths);
  if (!(await privateDirectory(paths.directory, false))) {
    // Check each parent before creating anything inside it.
    for (const parent of ancestors) {
      await privateDirectory(parent, true, true);
      if (!(await paymentPathsArePrivate([parent]))) fail();
    }
    // A crash may leave an empty staging folder. Keep it outside the enumerated buyer/seller IDs.
    await privateDirectory(paths.directory, true, true, paths.paymentRoot);
  }
  // Restored directories and their existing journal and lock share one ACL read.
  await refuseExposedPaymentPaths(paths, ancestors);
}
export async function checkPrivatePaymentPaths(
  paths: PaymentPaths,
): Promise<boolean> {
  const ancestors = WINDOWS ? paymentAncestors(paths) : [];
  if (!(await privateDirectory(paths.directory, false))) return false;
  if (WINDOWS) await refuseExposedPaymentPaths(paths, ancestors);
  return true;
}
// Read-only validation; a missing directory is clear, unsafe existing components are refused.
export function checkPrivateDirectory(path: string): Promise<boolean> {
  return privateDirectory(path, false);
}

interface Named {
  opened: Stats;
  named: Stats;
}
const inspected = async (file: FileHandle, path: string): Promise<Named> => ({
  opened: await file.stat(),
  named: await lstat(path),
});
const replaced = ({ opened, named }: Named) =>
  opened.dev !== named.dev || opened.ino !== named.ino;

// The handle still names `path` (same device and inode), is a single-link regular file and is owned.
function checkedFile(seen: Named, maxBytes: number, maxLinks = 1) {
  const { opened, named } = seen;
  if (
    named.isSymbolicLink() ||
    replaced(seen) ||
    !opened.isFile() ||
    opened.nlink > maxLinks ||
    opened.size > maxBytes
  )
    fail();
  owned(opened, FILE_MODES.privateFile);
  return opened;
}

async function sameFile(file: FileHandle, path: string, maxBytes: number) {
  return checkedFile(await inspected(file, path), maxBytes);
}

export function readPrivateFile(
  path: string,
  maxBytes: number,
): Promise<string | undefined> {
  return readLinkedFile(path, maxBytes, 1);
}
function readLinkedFile(
  path: string,
  maxBytes: number,
  maxLinks: number,
): Promise<string | undefined> {
  const read = async (attempts: number): Promise<string | undefined> => {
    let file: FileHandle;
    try {
      file = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    try {
      const seen = await inspected(file, path);
      if (attempts > 1 && seen.named.isFile() && replaced(seen))
        return await read(attempts - 1);
      const info = checkedFile(seen, maxBytes, maxLinks);
      // One byte of room past the size seen, so a file that grew is caught rather than cut.
      const bytes = Buffer.alloc(info.size + 1);
      let total = 0;
      let bytesRead: number;
      do {
        ({ bytesRead } = await file.read(
          bytes,
          total,
          bytes.length - total,
          total,
        ));
        total += bytesRead;
      } while (bytesRead > 0 && total < bytes.length);
      if (total !== info.size) fail();
      return new TextDecoder('utf-8', { fatal: true }).decode(
        bytes.subarray(0, total),
      );
    } finally {
      await file.close();
    }
  };
  return guarded(() => read(PRIVATE_FILE_READ.attempts));
}

export const PRIVATE_TEMPORARY_SUFFIX = /\.[\da-f-]{36}\.tmp$/;

export function privateTemporaryPath(path: string): string {
  return `${path}.${randomUUID()}.tmp`;
}

// Exclusive publication links the fully synced stage without replacing an existing destination.
export function writePrivateFile(
  path: string,
  text: string,
  maxBytes: number,
  options: { exclusive?: boolean } = {},
): Promise<void> {
  return guarded(async () => {
    if (Buffer.byteLength(text) > maxBytes) fail();
    const parent = await open(
      dirname(path),
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    const temporary = privateTemporaryPath(path);
    try {
      owned(await parent.stat(), FILE_MODES.privateDirectory);
      const file = await open(temporary, NEW_FILE, FILE_MODES.privateFile);
      try {
        await file.writeFile(text);
        await file.sync();
      } finally {
        await file.close();
      }
      const before = await parent.stat();
      const named = await lstat(dirname(path));
      if (before.dev !== named.dev || before.ino !== named.ino) fail();
      if (options.exclusive) {
        await link(temporary, path);
        await unlink(temporary);
      } else await rename(temporary, path);
      if (process.platform !== 'win32') await parent.sync();
    } finally {
      await unlink(temporary).catch(() => {});
      await parent.close();
    }
  });
}

// Creates a durable audit record without replacing an existing name. A failed or
// interrupted write is deliberately retained so a later operation cannot retry blindly.
export function writePrivateFileOnce(
  path: string,
  text: string,
  maxBytes: number,
): Promise<void> {
  return guarded(async () => {
    if (Buffer.byteLength(text) > maxBytes) fail();
    const parent = await open(
      dirname(path),
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      owned(await parent.stat(), FILE_MODES.privateDirectory);
      const file = await open(path, NEW_FILE, FILE_MODES.privateFile);
      try {
        await file.writeFile(text);
        await file.sync();
        await sameFile(file, path, maxBytes);
        const before = await parent.stat();
        const named = await lstat(dirname(path));
        if (before.dev !== named.dev || before.ino !== named.ino) fail();
        if (process.platform !== 'win32') await parent.sync();
      } finally {
        await file.close();
      }
    } finally {
      await parent.close();
    }
  });
}

export interface ProcessLock {
  // Fails if the lock file at the path is no longer the one this process holds.
  verify(): Promise<void>;
  release(options?: { preserve?: boolean }): Promise<void>;
}

export interface ProcessLockOwner {
  pid: number;
  host: string;
  tag?: string;
}

interface RecordedOwner extends ProcessLockOwner {
  space?: unknown;
  machine?: unknown;
  boot?: unknown;
}

// Lock paths this process holds or is acquiring, so it never acquires one twice.
const HELD = new Set<string>();
// Lock files (device and inode) this process created, with their open handles, so its own pid in a
// lock file that is not one of them (an earlier run that reused the pid, such as pid 1 in a restarted
// container) reads as stale, however the path to it is spelled. Holding the handle keeps the inode in use,
// so the file system can never give that inode to another file while it is listed here.
const OWN_FILES = new Map<string, FileHandle>();

const errorCode = (error: unknown) =>
  error instanceof Error && 'code' in error ? String(error.code) : '';
const identity = (info: Stats) => `${info.dev}:${info.ino}`;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

// Whether the file is one this process created and still holds open.
async function ownFile(inspected: Stats) {
  const file = OWN_FILES.get(identity(inspected));
  if (!file) return false;
  try {
    return identity(await file.stat()) === identity(inspected);
  } catch {
    return false;
  }
}

let place: Promise<LockPlace> | undefined;
const here = async () => ({
  ...(await (place ??= lockPlace())),
  host: hostname(),
});
const processSpace = () => readlink('/proc/self/ns/pid').catch(() => undefined);
const untouched = (inspected: Stats) =>
  Date.now() - inspected.mtimeMs >= PROCESS_LOCK.emptyGraceMs;

async function stale(owner: RecordedOwner, inspected: Stats) {
  const current = await here();
  if (!samePlace(owner, current)) return false;
  if (
    owner.space !== undefined &&
    owner.space !== (await processSpace()) &&
    !untouched(inspected)
  )
    return false;
  if (owner.pid === process.pid) return !(await ownFile(inspected));
  return restartedSince(owner, current) || !alive(owner.pid);
}
async function ownerAt(path: string): Promise<RecordedOwner | undefined> {
  const text = await readLinkedFile(
    path,
    PROCESS_LOCK.maxBytes,
    PROCESS_LOCK.maxLinks,
  );
  if (text === undefined) return undefined;
  const owner: unknown = JSON.parse(text);
  if (
    !owner ||
    typeof owner !== 'object' ||
    !('pid' in owner) ||
    !('host' in owner) ||
    !Number.isSafeInteger(owner.pid) ||
    Number(owner.pid) <= 0 ||
    Number(owner.pid) > PROCESS_LOCK.maxPid ||
    typeof owner.host !== 'string'
  )
    return fail();
  const tag = 'tag' in owner ? owner.tag : undefined;
  if (tag !== undefined && typeof tag !== 'string') return fail();
  return {
    pid: Number(owner.pid),
    host: owner.host,
    ...(tag === undefined ? {} : { tag }),
    ...('space' in owner ? { space: owner.space } : {}),
    ...('machine' in owner ? { machine: owner.machine } : {}),
    ...('boot' in owner ? { boot: owner.boot } : {}),
  };
}

export function processLockLiveOwner(path: string) {
  return guarded(async () => {
    const inspected = await lstat(path).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      },
    );
    if (!inspected) return undefined;
    const owner = await ownerAt(path);
    if (!owner || !samePlace(owner, await here())) return undefined;
    if (await stale(owner, inspected)) return undefined;
    const { pid, host, tag } = owner;
    return tag === undefined ? { pid, host } : { pid, host, tag };
  });
}

export async function processLockHeld(path: string) {
  return Boolean(await processLockLiveOwner(path));
}

async function abandoned(path: string, inspected: Stats) {
  if (inspected.size > 0) {
    const owner = await ownerAt(path);
    return owner !== undefined && (await stale(owner, inspected));
  }
  return emptyFileAbandoned(path, inspected);
}

export async function emptyFileAbandoned(path: string, inspected: Stats) {
  return (
    inspected.size === 0 &&
    untouched(inspected) &&
    (await readPrivateFile(path, 0)) === '' &&
    !(await ownFile(inspected)) &&
    (await openOnlyHere(path, inspected))
  );
}

const guardOf = (path: string) => `${path}${PROCESS_LOCK.guardSuffix}`;

export async function processLockBlocked(path: string) {
  if (await lockFileBlocked(path)) return true;
  const present = await lstat(path).then(
    () => true,
    () => false,
  );
  return present && (await lockFileBlocked(guardOf(path)));
}

async function lockFileBlocked(path: string) {
  try {
    return !(await abandoned(path, await lstat(path)));
  } catch (error) {
    return errorCode(error) !== 'ENOENT';
  }
}

async function instanceAt(path: string) {
  const info = await lstat(path, { bigint: true });
  const text = await readLinkedFile(
    path,
    PROCESS_LOCK.maxBytes,
    PROCESS_LOCK.maxLinks,
  );
  return createHash('sha256')
    .update([info.dev, info.ino, info.mtimeNs, text].join(':'))
    .digest('hex');
}

async function instanceIfDead(path: string) {
  const instance = await instanceAt(path);
  if (!(await abandoned(path, await lstat(path)))) return fail();
  if ((await instanceAt(path)) !== instance) return fail();
  return instance;
}

async function withdraw(path: string, created: Created) {
  await sameFile(created.file, path, PROCESS_LOCK.maxBytes)
    .then(() => unlink(path))
    .catch(() => {});
  OWN_FILES.delete(created.id);
  await created.file.close();
}

async function sweep(path: string, replaced: Stats) {
  const directory = dirname(path);
  const prefix = `${basename(path)}.`;
  for (const name of await readdir(directory)) {
    if (!name.startsWith(prefix)) continue;
    const left = join(directory, name);
    const unused = async () =>
      name.endsWith(PROCESS_LOCK.successorSuffix) ||
      (left === guardOf(path) && !(await lockFileBlocked(left))) ||
      (PRIVATE_TEMPORARY_SUFFIX.test(name) &&
        identity(await lstat(left)) === identity(replaced));
    await unused()
      .then((remove) => (remove ? unlink(left) : undefined))
      .catch(() => {});
  }
}

async function replaceDead(path: string, dead: string, claim: string) {
  const guard = await create(guardOf(path));
  try {
    if (!guard) await instanceIfDead(guardOf(path));
    const replaced = await lstat(path);
    if ((await instanceAt(path)) !== dead) fail();
    await rename(claim, path);
    await sweep(path, replaced).catch(() => {});
  } finally {
    if (guard) await withdraw(guardOf(path), guard);
  }
}

async function takeOver(path: string, tag?: string): Promise<Created> {
  const dead = await instanceIfDead(path);
  let instance = dead;
  for (;;) {
    const claim = `${path}.${instance}${PROCESS_LOCK.successorSuffix}`;
    const claimed = await create(claim, tag);
    if (!claimed) {
      instance = await instanceIfDead(claim);
      continue;
    }
    try {
      await replaceDead(path, dead, claim);
      return claimed;
    } catch (error) {
      await withdraw(claim, claimed);
      throw error;
    }
  }
}

interface Created {
  file: FileHandle;
  id: string;
}

// The file is recorded as this process's own before its owner record is written, so no takeover
// in this process can judge it stale.
async function writeOwner(path: string, owner: string): Promise<Created> {
  const file = await open(path, NEW_FILE, FILE_MODES.privateFile);
  let id: string | undefined;
  try {
    id = identity(await file.stat());
    OWN_FILES.set(id, file);
    await file.writeFile(owner);
    await file.sync();
    return { file, id };
  } catch (error) {
    if (id) OWN_FILES.delete(id);
    await file.close();
    await unlink(path).catch(() => {});
    throw error;
  }
}

async function publish(path: string, owner: string): Promise<Created> {
  const staged = privateTemporaryPath(path);
  const written = await writeOwner(staged, owner);
  let linked = false;
  try {
    await link(staged, path);
    linked = true;
    await unlink(staged);
    return written;
  } catch (error) {
    OWN_FILES.delete(written.id);
    await written.file.close();
    await unlink(staged).catch(() => {});
    if (linked) await unlink(path).catch(() => {});
    if (!NO_HARD_LINK_CODES.has(errorCode(error))) throw error;
  }
  return writeOwner(path, owner);
}

async function create(
  path: string,
  tag?: string,
): Promise<Created | undefined> {
  const taken = await lstat(path).then(
    () => true,
    () => false,
  );
  if (taken) return undefined;
  const space = await processSpace();
  const { hardware: _hardware, ...location } = await here();
  const owner = {
    pid: process.pid,
    ...location,
    id: randomUUID(),
    ...(space === undefined ? {} : { space }),
    ...(tag === undefined ? {} : { tag }),
  };
  try {
    return await publish(path, JSON.stringify(owner));
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return undefined;
    throw error;
  }
}

// The canonical directory, so one directory reached by two spellings is one key.
function lockKey(path: string) {
  return join(realpathSync.native(dirname(path)), basename(path));
}

export function heldInProcess(path: string): boolean {
  try {
    return HELD.has(lockKey(path));
  } catch {
    return false;
  }
}

export function acquireProcessLock(
  path: string,
  options: { allowTakeover?: boolean; tag?: string } = {},
): Promise<ProcessLock> {
  let key: string;
  try {
    key = lockKey(path);
  } catch {
    return guarded(async () => fail());
  }
  if (HELD.has(key)) return guarded(async () => fail());
  // Reserved before any await, so two acquisitions in this process never both proceed.
  HELD.add(key);
  return guarded(async () => {
    const created =
      (await create(path, options.tag)) ??
      (options.allowTakeover === false
        ? undefined
        : await takeOver(path, options.tag));
    if (!created) return fail();
    const { file, id } = created;
    const verify = () =>
      guarded(async () => {
        await sameFile(file, path, PROCESS_LOCK.maxBytes);
      });
    try {
      await verify();
    } catch (error) {
      OWN_FILES.delete(id);
      await file.close();
      throw error;
    }
    let released = false;
    return {
      verify,
      release: (options: { preserve?: boolean } = {}) =>
        guarded(async () => {
          if (released) return;
          released = true;
          try {
            await sameFile(file, path, PROCESS_LOCK.maxBytes);
            if (!options.preserve) await unlink(path);
          } finally {
            HELD.delete(key);
            OWN_FILES.delete(id);
            await file.close();
          }
        }),
    };
  }).catch((error: unknown) => {
    HELD.delete(key);
    throw error;
  });
}

export async function tryAcquireProcessLock(
  path: string,
  options: { allowTakeover?: boolean; tag?: string } = {},
) {
  try {
    return await acquireProcessLock(path, options);
  } catch (error) {
    if (await processLockHeld(path).catch(() => false)) return undefined;
    throw error;
  }
}
