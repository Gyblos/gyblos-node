import assert from 'node:assert/strict';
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
import {
  activateRoot,
  exitedPid,
  fixture,
  leaveLock,
  livePid,
  sabotagedProtection,
} from './support/wallet-library-lock';

const HOUR_MS = 60 * 60 * 1000;
const TEMPORARY_ID = '0f8c1e2a-3b4d-4e5f-8a9b-0c1d2e3f4a5b';
const VERSION_ONE_ID = '0f8c1e2a-3b4d-1e5f-8a9b-0c1d2e3f4a5b';
const CANARY = 'canary-7f3a';

function settled(promise: Promise<unknown>) {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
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
  assert.equal(
    await activateRoot(context, async () => undefined),
    WALLET_STATUS.READY,
  );
});

void test('a staging name whose suffix is not a v4 uuid still needs recovery', async (context) => {
  assert.equal(
    await activateRoot(context, async (lock) => {
      await mkdir(
        desktopWalletLibraryTemporary(
          lock,
          DESKTOP_WALLET_LIBRARY.STAGING,
          VERSION_ONE_ID,
        ),
        { mode: 0o700 },
      );
    }),
    WALLET_STATUS.RECOVERY_REQUIRED,
  );
});

void test('any other entry beside the library lock still needs recovery', async (context) => {
  assert.equal(
    await activateRoot(context, async (lock) => {
      await mkdir(`${lock}.staging-notes`, { mode: 0o700 });
    }),
    WALLET_STATUS.RECOVERY_REQUIRED,
  );
});

void test('a temporary name of the library lock that holds other content still needs recovery', async (context) => {
  assert.equal(
    await activateRoot(context, async (lock) => {
      const staging = desktopWalletLibraryTemporary(
        lock,
        DESKTOP_WALLET_LIBRARY.STAGING,
        TEMPORARY_ID,
      );
      await mkdir(staging, { mode: 0o700 });
      await writeFile(join(staging, 'wallet.enc'), CANARY, { mode: 0o600 });
    }),
    WALLET_STATUS.RECOVERY_REQUIRED,
  );
});

void test('an aged lock directory without an owner record that holds other content stays busy and keeps it', async (context) => {
  const f = await fixture(context);
  await mkdir(f.paths.lock, { mode: 0o700 });
  await writeFile(join(f.paths.lock, 'wallet.enc'), CANARY, { mode: 0o600 });
  const past = new Date(Date.now() - HOUR_MS);
  await utimes(f.paths.lock, past, past);
  await assert.rejects(f.library.summary(), {
    code: WALLET_LIBRARY_ERROR.BUSY,
  });
  assert.equal(
    await readFile(join(f.paths.lock, 'wallet.enc'), 'utf8'),
    CANARY,
  );
});

void test('a dead owner lock directory that holds other content stays busy and keeps it', async (context) => {
  const f = await fixture(context);
  await leaveLock(f.paths.lock, f.paths.lockOwner, String(exitedPid()));
  await writeFile(join(f.paths.lock, 'wallet.enc'), CANARY, { mode: 0o600 });
  await assert.rejects(f.library.summary(), {
    code: WALLET_LIBRARY_ERROR.BUSY,
  });
  assert.equal(
    await readFile(join(f.paths.lock, 'wallet.enc'), 'utf8'),
    CANARY,
  );
});

void test('two spellings of one wallet root through a symlinked parent share the in-process holds', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-stale-lock-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const real = join(home, 'real');
  await mkdir(real, { mode: 0o700 });
  const root = join(real, 'desktop');
  const alias = join(home, 'alias', 'desktop');
  const protection = disposableProtection();
  await createWalletService(root, protection).summary();
  await symlink(real, join(home, 'alias'));
  let enter: () => void = () => undefined;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const holder = settled(
    createWalletLibrary(root, {
      ...protection,
      decrypt: async (ciphertext) => {
        enter();
        await gate;
        return protection.decrypt(ciphertext);
      },
    }).summary(),
  );
  await Promise.race([entered, holder]);
  const second = await settled(
    createWalletLibrary(alias, protection).summary(),
  );
  open();
  const holderOutcome = await holder;
  assert.equal(
    (second as { code?: unknown } | undefined)?.code,
    WALLET_LIBRARY_ERROR.BUSY,
  );
  assert.equal(holderOutcome, undefined);
});
