import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { BackupDialogs } from '@gyblos/desktop/wallet';
import { createBackupCodec } from '@gyblos/desktop/wallet-backup';
import { createDesktopWalletSession } from '@gyblos/desktop/wallet-session';

import {
  disposableIdentity,
  disposableProtection,
  TEST_BACKUP_PASSWORD,
} from './portable-backup-fixture';

export async function fixture(context: {
  after(fn: () => Promise<void>): void;
}) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-session-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'wallet');
  const protection = disposableProtection();
  const controller = new AbortController();
  const imported = disposableIdentity();
  const path = join(home, 'restore.json');
  await writeFile(
    path,
    await createBackupCodec().seal(imported.secret, TEST_BACKUP_PASSWORD),
  );
  const saved = join(home, 'saved.json');
  const dialogs: BackupDialogs = {
    approve: async () => true,
    save: async () => saved,
    select: async () => path,
  };
  const open = () =>
    createDesktopWalletSession(
      root,
      protection,
      dialogs,
      controller.signal,
      async () => true,
    );
  return {
    home,
    root,
    protection,
    controller,
    imported,
    path,
    saved,
    dialogs,
    open,
  };
}
