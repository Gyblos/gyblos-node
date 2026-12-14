import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { desktopWalletLibraryPaths } from '@gyblos/config/home-desktop';
import {
  createWalletService,
  type BackupDialogs,
  type WalletProtection,
} from '@gyblos/desktop/wallet';
import { createWalletLibrary } from '@gyblos/desktop/wallet-library';
import { createDesktopWalletSession } from '@gyblos/desktop/wallet-session';

import { disposableProtection } from './portable-backup-fixture';

export const CANARY = 'canary-7f3a';

export async function fixture(context: {
  after(fn: () => Promise<void>): void;
}) {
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

export function exitedPid() {
  const child = spawnSync(process.execPath, ['--version']);
  assert.ok(child.pid);
  return child.pid;
}

export function livePid(context: { after(fn: () => void): void }) {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
    stdio: 'ignore',
  });
  context.after(() => {
    child.kill();
  });
  assert.ok(child.pid);
  return child.pid;
}

export async function leaveLock(
  directory: string,
  owner: string,
  record: string,
) {
  await mkdir(directory, { mode: 0o700 });
  await writeFile(owner, record, { mode: 0o600 });
}

export function sabotagedProtection(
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

export async function activateRoot(
  context: { after(fn: () => Promise<void>): void },
  leftovers: (lock: string) => Promise<void>,
) {
  return (await activateRootEntries(context, leftovers)).status;
}

export async function activateRootEntries(
  context: { after(fn: () => Promise<void>): void },
  leftovers: (lock: string) => Promise<void>,
) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-stale-lock-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'wallet');
  await mkdir(root, { mode: 0o700 });
  const paths = desktopWalletLibraryPaths(root);
  await leaveLock(paths.lock, paths.lockOwner, String(exitedPid()));
  await leftovers(paths.lock);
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
  return {
    status: collection.wallet.status,
    names: (await readdir(root)).sort(),
  };
}
