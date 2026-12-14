import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { desktopWalletLibraryPaths } from '@gyblos/config/home-desktop';
import { createWalletService } from '@gyblos/desktop/wallet';
import {
  createWalletLibrary,
  WALLET_LIBRARY_ERROR,
} from '@gyblos/desktop/wallet-library';

import { disposableProtection } from './support/portable-backup-fixture';

const OWNER_RECORD = 'owner.pid';

async function fixture(context: { after(fn: () => Promise<void>): void }) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-stale-lock-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'desktop');
  const protection = disposableProtection();
  const initial = await createWalletService(root, protection).summary();
  assert.ok(initial.address);
  return {
    root,
    lock: desktopWalletLibraryPaths(root).lock,
    initial,
    library: createWalletLibrary(root, protection),
  };
}

function exitedPid() {
  const child = spawnSync(process.execPath, ['--version']);
  assert.ok(child.pid);
  return child.pid;
}

async function leaveLock(lock: string, record: string) {
  await mkdir(lock, { mode: 0o700 });
  await writeFile(join(lock, OWNER_RECORD), record, { mode: 0o600 });
}

void test('a lock left by a dead owner does not make the next open busy', async (context) => {
  const f = await fixture(context);
  await leaveLock(f.lock, String(exitedPid()));
  const summary = await f.library.summary();
  assert.equal(summary.activeAddress, f.initial.address);
  await assert.rejects(lstat(f.lock), { code: 'ENOENT' });
});

void test('a lock whose owner record names a live process stays busy and is not stolen', async (context) => {
  const f = await fixture(context);
  await leaveLock(f.lock, String(process.pid));
  await assert.rejects(f.library.summary(), {
    code: WALLET_LIBRARY_ERROR.BUSY,
  });
  assert.equal(
    await readFile(join(f.lock, OWNER_RECORD), 'utf8'),
    String(process.pid),
  );
});

void test('a lock without an owner record from an earlier version stays busy', async (context) => {
  const f = await fixture(context);
  await mkdir(f.lock, { mode: 0o700 });
  await assert.rejects(f.library.summary(), {
    code: WALLET_LIBRARY_ERROR.BUSY,
  });
  assert.ok((await lstat(f.lock)).isDirectory());
});

void test('a lock with an unparseable owner record stays busy', async (context) => {
  const f = await fixture(context);
  await leaveLock(f.lock, 'not-a-pid');
  await assert.rejects(f.library.summary(), {
    code: WALLET_LIBRARY_ERROR.BUSY,
  });
  assert.ok((await lstat(f.lock)).isDirectory());
});
