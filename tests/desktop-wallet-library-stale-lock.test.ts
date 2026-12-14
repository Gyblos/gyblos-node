import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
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
} from '@gyblos/config/home-desktop';
import { createWalletService } from '@gyblos/desktop/wallet';
import {
  createWalletLibrary,
  WALLET_LIBRARY_ERROR,
} from '@gyblos/desktop/wallet-library';

import { disposableProtection } from './support/portable-backup-fixture';

const HOUR_MS = 60 * 60 * 1000;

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

async function leaveLock(directory: string, owner: string, record: string) {
  await mkdir(directory, { mode: 0o700 });
  await writeFile(owner, record, { mode: 0o600 });
}

void test('a lock left by a dead owner does not make the next open busy', async (context) => {
  const f = await fixture(context);
  await leaveLock(f.paths.lock, f.paths.lockOwner, String(exitedPid()));
  const summary = await f.library.summary();
  assert.equal(summary.activeAddress, f.initial.address);
  await assert.rejects(lstat(f.paths.lock), { code: 'ENOENT' });
});

void test('a lock whose owner record names a live process stays busy and is not stolen', async (context) => {
  const f = await fixture(context);
  await leaveLock(f.paths.lock, f.paths.lockOwner, String(process.pid));
  await assert.rejects(f.library.summary(), {
    code: WALLET_LIBRARY_ERROR.BUSY,
  });
  assert.equal(await readFile(f.paths.lockOwner, 'utf8'), String(process.pid));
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
  await leaveLock(f.paths.reclaim, f.paths.reclaimOwner, String(process.pid));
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
  await leaveLock(f.paths.reclaim, f.paths.reclaimOwner, String(process.pid));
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
