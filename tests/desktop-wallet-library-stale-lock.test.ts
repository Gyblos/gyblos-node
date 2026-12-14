import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  DESKTOP_WALLET_LIBRARY,
  desktopWalletLibraryPaths,
  desktopWalletLibraryTemporary,
} from '@gyblos/config/home-desktop';
import {
  createWalletService,
  WALLET_STATUS,
  type BackupDialogs,
  type WalletProtection,
} from '@gyblos/desktop/wallet';
import {
  WALLET_DIAGNOSTIC_CODES,
  WALLET_DIAGNOSTIC_PHASES,
} from '@gyblos/desktop/wallet-constants';
import { walletFailure } from '@gyblos/desktop/wallet-diagnostics';
import {
  createWalletLibrary,
  WALLET_LIBRARY_ERROR,
} from '@gyblos/desktop/wallet-library';
import { createDesktopWalletSession } from '@gyblos/desktop/wallet-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { disposableProtection } from './support/portable-backup-fixture';

const HOUR_MS = 60 * 60 * 1000;
const TEMPORARY_ID = '0f8c1e2a-3b4d-4e5f-8a9b-0c1d2e3f4a5b';
const VERSION_ONE_ID = '0f8c1e2a-3b4d-1e5f-8a9b-0c1d2e3f4a5b';
const CANARY = 'canary-7f3a';

async function fixture(context: { after(fn: () => Promise<void>): void }) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-stale-lock-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'desktop');
  const protection = disposableProtection();
  const initial = await createWalletService(root, protection).summary();
  assert.ok(initial.address);
  return {
    root,
    paths: desktopWalletLibraryPaths(root),
    initial,
    library: createWalletLibrary(root, protection),
  };
}

function exitedPid() {
  const child = spawnSync(process.execPath, ['--version']);
  assert.ok(child.pid);
  return child.pid;
}

function livePid(context: { after(fn: () => void): void }) {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
    stdio: 'ignore',
  });
  context.after(() => {
    child.kill();
  });
  assert.ok(child.pid);
  return child.pid;
}

async function leaveLock(directory: string, owner: string, record: string) {
  await mkdir(directory, { mode: 0o700 });
  await writeFile(owner, record, { mode: 0o600 });
}

function sabotagedProtection(
  protection: WalletProtection,
  sabotage: () => Promise<void>,
): WalletProtection {
  let armed = true;
  return {
    ...protection,
    decrypt: async (ciphertext) => {
      if (armed) {
        armed = false;
        await sabotage();
      }
      return protection.decrypt(ciphertext);
    },
  };
}

async function activateRoot(
  context: { after(fn: () => Promise<void>): void },
  leftovers: (lock: string) => string[],
) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-stale-lock-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'wallet');
  await mkdir(root, { mode: 0o700 });
  const paths = desktopWalletLibraryPaths(root);
  await leaveLock(paths.lock, paths.lockOwner, String(exitedPid()));
  for (const name of leftovers(paths.lock)) await mkdir(name, { mode: 0o700 });
  const dialogs: BackupDialogs = {
    approve: async () => true,
    save: async () => join(home, 'saved.json'),
    select: async () => join(home, 'restore.json'),
  };
  const session = createDesktopWalletSession(
    root,
    disposableProtection(),
    dialogs,
    new AbortController().signal,
    async () => true,
  );
  const collection = await session.activate();
  return collection.wallet.status;
}

void test('a lock left by a dead owner does not make the next open busy', async (context) => {
  const f = await fixture(context);
  await leaveLock(f.paths.lock, f.paths.lockOwner, String(exitedPid()));
  const summary = await f.library.summary();
  assert.equal(summary.activeAddress, f.initial.address);
  await assert.rejects(lstat(f.paths.lock), { code: 'ENOENT' });
});

void test('a lock whose owner record names another live process stays busy and is not stolen', async (context) => {
  const f = await fixture(context);
  const other = String(livePid(context));
  await leaveLock(f.paths.lock, f.paths.lockOwner, other);
  await assert.rejects(f.library.summary(), {
    code: WALLET_LIBRARY_ERROR.BUSY,
  });
  assert.equal(await readFile(f.paths.lockOwner, 'utf8'), other);
});

void test('a lock this process left with no open operation is reclaimed on the next open', async (context) => {
  const f = await fixture(context);
  await leaveLock(f.paths.lock, f.paths.lockOwner, String(process.pid));
  const summary = await f.library.summary();
  assert.equal(summary.activeAddress, f.initial.address);
  await assert.rejects(lstat(f.paths.lock), { code: 'ENOENT' });
});

void test('a fresh lock without an owner record stays busy within the grace period', async (context) => {
  const f = await fixture(context);
  await mkdir(f.paths.lock, { mode: 0o700 });
  await assert.rejects(f.library.summary(), {
    code: WALLET_LIBRARY_ERROR.BUSY,
  });
  assert.ok((await lstat(f.paths.lock)).isDirectory());
});

void test('a lock without an owner record older than the grace period is recovered', async (context) => {
  const f = await fixture(context);
  await mkdir(f.paths.lock, { mode: 0o700 });
  const past = new Date(Date.now() - HOUR_MS);
  await utimes(f.paths.lock, past, past);
  const summary = await f.library.summary();
  assert.equal(summary.activeAddress, f.initial.address);
  await assert.rejects(lstat(f.paths.lock), { code: 'ENOENT' });
});

void test('a lock with an unparseable owner record stays busy', async (context) => {
  const f = await fixture(context);
  await leaveLock(f.paths.lock, f.paths.lockOwner, 'not-a-pid');
  await assert.rejects(f.library.summary(), {
    code: WALLET_LIBRARY_ERROR.BUSY,
  });
  assert.ok((await lstat(f.paths.lock)).isDirectory());
});

void test('a symlinked lock path stays busy and never removes the target owner record', async (context) => {
  const f = await fixture(context);
  const target = join(f.root, 'elsewhere');
  const dead = String(exitedPid());
  await leaveLock(
    target,
    join(target, DESKTOP_WALLET_LIBRARY.LOCK_OWNER),
    dead,
  );
  await symlink(target, f.paths.lock);
  await assert.rejects(f.library.summary(), {
    code: WALLET_LIBRARY_ERROR.BUSY,
  });
  assert.equal(
    await readFile(join(target, DESKTOP_WALLET_LIBRARY.LOCK_OWNER), 'utf8'),
    dead,
  );
});

void test('an open that finds a reclaim in progress stays busy and leaves a dead lock alone', async (context) => {
  const f = await fixture(context);
  await leaveLock(f.paths.lock, f.paths.lockOwner, String(exitedPid()));
  await leaveLock(
    f.paths.reclaim,
    f.paths.reclaimOwner,
    String(livePid(context)),
  );
  await assert.rejects(f.library.summary(), {
    code: WALLET_LIBRARY_ERROR.BUSY,
  });
  assert.ok((await lstat(f.paths.lock)).isDirectory());
});

void test('a reclaim left by a dead owner is recovered and removed with the lock', async (context) => {
  const f = await fixture(context);
  await leaveLock(f.paths.lock, f.paths.lockOwner, String(exitedPid()));
  await leaveLock(f.paths.reclaim, f.paths.reclaimOwner, String(exitedPid()));
  const summary = await f.library.summary();
  assert.equal(summary.activeAddress, f.initial.address);
  await assert.rejects(lstat(f.paths.lock), { code: 'ENOENT' });
  await assert.rejects(lstat(f.paths.reclaim), { code: 'ENOENT' });
});

void test('a free lock is not published while a live reclaim holds the mutex', async (context) => {
  const f = await fixture(context);
  await leaveLock(
    f.paths.reclaim,
    f.paths.reclaimOwner,
    String(livePid(context)),
  );
  await assert.rejects(f.library.summary(), {
    code: WALLET_LIBRARY_ERROR.BUSY,
  });
  await assert.rejects(lstat(f.paths.lock), { code: 'ENOENT' });
});

void test('two opens that meet a dead lock and a dead reclaim both fail busy, never with a raw recovery error', async (context) => {
  const f = await fixture(context);
  await leaveLock(f.paths.lock, f.paths.lockOwner, String(exitedPid()));
  await leaveLock(f.paths.reclaim, f.paths.reclaimOwner, String(exitedPid()));
  const results = await Promise.allSettled([
    f.library.summary(),
    f.library.summary(),
  ]);
  assert.ok(results.some((result) => result.status === 'fulfilled'));
  for (const result of results)
    if (result.status === 'rejected')
      assert.equal(
        (result.reason as { code?: unknown }).code,
        WALLET_LIBRARY_ERROR.BUSY,
      );
});

void test('a root holding only the library lock and its own temporary names creates a fresh wallet', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-stale-lock-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'wallet');
  await mkdir(root, { mode: 0o700 });
  const paths = desktopWalletLibraryPaths(root);
  await leaveLock(paths.lock, paths.lockOwner, String(exitedPid()));
  await mkdir(
    desktopWalletLibraryTemporary(
      paths.lock,
      DESKTOP_WALLET_LIBRARY.STAGING,
      TEMPORARY_ID,
    ),
    { mode: 0o700 },
  );
  await mkdir(
    desktopWalletLibraryTemporary(
      paths.lock,
      DESKTOP_WALLET_LIBRARY.RETIRED,
      TEMPORARY_ID,
    ),
    { mode: 0o700 },
  );
  const dialogs: BackupDialogs = {
    approve: async () => true,
    save: async () => join(home, 'saved.json'),
    select: async () => join(home, 'restore.json'),
  };
  const session = createDesktopWalletSession(
    root,
    disposableProtection(),
    dialogs,
    new AbortController().signal,
    async () => true,
  );
  const collection = await session.activate();
  assert.equal(collection.wallet.status, WALLET_STATUS.READY);
});

void test('an invalid owner record is reported content-free and keeps the lock busy', async (context) => {
  const f = await fixture(context);
  await leaveLock(f.paths.lock, f.paths.lockOwner, CANARY);
  const records: DiagnosticRecord[] = [];
  const library = createWalletLibrary(
    f.root,
    disposableProtection(),
    walletFailure((record) => records.push(record)),
  );
  await assert.rejects(library.summary(), {
    code: WALLET_LIBRARY_ERROR.BUSY,
  });
  assert.equal(records.length, 1);
  const record = records[0]!;
  assert.equal(record.phase, WALLET_DIAGNOSTIC_PHASES.LOCK);
  assert.equal(record.code, WALLET_DIAGNOSTIC_CODES.LOCK_OWNER_INVALID);
  assert.equal(JSON.stringify(records).includes(CANARY), false);
  assert.equal(JSON.stringify(records).includes(f.root), false);
});

void test('a release failure through the public entry leaves a lock this process no longer holds, and the next open reclaims it', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-stale-lock-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'desktop');
  const paths = desktopWalletLibraryPaths(root);
  const protection = disposableProtection();
  const initial = await createWalletService(root, protection).summary();
  const displaced = join(home, 'displaced-lock');
  const records: DiagnosticRecord[] = [];
  const library = createWalletLibrary(
    root,
    sabotagedProtection(protection, async () => {
      await rename(paths.lock, displaced);
      await leaveLock(paths.lock, paths.lockOwner, String(process.pid));
    }),
    walletFailure((record) => records.push(record)),
  );
  await assert.rejects(library.summary(), {
    code: WALLET_LIBRARY_ERROR.RECOVERY_REQUIRED,
  });
  assert.equal(records.length, 1);
  assert.equal(records[0]!.phase, WALLET_DIAGNOSTIC_PHASES.CLEANUP);
  assert.equal(records[0]!.code, WALLET_DIAGNOSTIC_CODES.LOCK_CLEANUP_FAILED);
  assert.equal(JSON.stringify(records).includes(home), false);
  const summary = await library.summary();
  assert.equal(summary.activeAddress, initial.address);
  await assert.rejects(lstat(paths.lock), { code: 'ENOENT' });
});

void test('a root holding only the library lock file creates a fresh wallet', async (context) => {
  assert.equal(await activateRoot(context, () => []), WALLET_STATUS.READY);
});

void test('a staging name whose suffix is not a v4 uuid still needs recovery', async (context) => {
  assert.equal(
    await activateRoot(context, (lock) => [
      desktopWalletLibraryTemporary(
        lock,
        DESKTOP_WALLET_LIBRARY.STAGING,
        VERSION_ONE_ID,
      ),
    ]),
    WALLET_STATUS.RECOVERY_REQUIRED,
  );
});

void test('any other entry beside the library lock still needs recovery', async (context) => {
  assert.equal(
    await activateRoot(context, (lock) => [`${lock}.staging-notes`]),
    WALLET_STATUS.RECOVERY_REQUIRED,
  );
});
