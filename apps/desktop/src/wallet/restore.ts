// Internal Node-only restoration into an absent wallet destination; no UI, IPC or funding.
// Once a destination is claimed, failures preserve encrypted state and require inspection.
import { lstat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { BackupError, createBackupCodec } from './backup/index';
import {
  WALLET,
  WALLET_DIAGNOSTIC_CODES,
  WALLET_DIAGNOSTIC_PHASES,
  WALLET_RESTORE_ERROR,
  WALLET_STATUS,
} from './constants';
import type { WalletReport } from './diagnostics';
import {
  ensureWalletRoot,
  isMissing,
  syncWalletDirectory,
  writeRestoredWallet,
} from './files';
import { walletAddress } from './key';
import type { WalletSummary } from './model';
import type { WalletProtection } from './protection';
import { WalletRestoreError } from './restore-error';
import { createWalletService, readExistingWallet } from './service';

export { WALLET_RESTORE_ERROR } from './constants';
export { WalletRestoreError } from './restore-error';

function cancelled(signal?: AbortSignal) {
  if (signal?.aborted)
    throw new WalletRestoreError(WALLET_RESTORE_ERROR.CANCELLED);
}
async function absentDestination(root: string) {
  try {
    const metadata = await lstat(root);
    if (!metadata.isDirectory() || metadata.isSymbolicLink())
      throw new WalletRestoreError(WALLET_RESTORE_ERROR.FAILED);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  try {
    await lstat(join(root, WALLET.DIRECTORY));
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  throw new WalletRestoreError(WALLET_RESTORE_ERROR.DESTINATION_EXISTS);
}
async function claim(root: string) {
  try {
    await mkdir(join(root, WALLET.DIRECTORY), {
      mode: WALLET.PRIVATE_DIRECTORY,
    });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
      throw new WalletRestoreError(WALLET_RESTORE_ERROR.DESTINATION_EXISTS);
    throw error;
  }
}
type RestoreSource = () => Promise<{ secret: string; address: string }>;
function serialized(
  run: (source: RestoreSource, signal?: AbortSignal) => Promise<WalletSummary>,
) {
  let active = false;
  return async (source: RestoreSource, signal?: AbortSignal) => {
    if (active) throw new WalletRestoreError(WALLET_RESTORE_ERROR.BUSY);
    active = true;
    try {
      return await run(source, signal);
    } finally {
      active = false;
    }
  };
}
async function rememberRecoveryFile(
  root: string,
  protection: WalletProtection | null,
  secret: string,
  restored: WalletSummary,
  signal: AbortSignal = new AbortController().signal,
  report?: WalletReport,
) {
  const wallet = createWalletService(
    root,
    protection,
    Promise.resolve(restored),
  );
  try {
    await wallet.rememberBackup(secret, signal);
  } catch {
    if (!signal.aborted)
      report?.(
        WALLET_DIAGNOSTIC_PHASES.VERIFY,
        WALLET_DIAGNOSTIC_CODES.BACKUP_RECORD_FAILED,
      );
  }
  return wallet.summary();
}
export function createWalletRestorer(
  root: string,
  protection: WalletProtection | null,
  report?: WalletReport,
) {
  const codec = createBackupCodec();
  async function restore(
    source: RestoreSource,
    signal?: AbortSignal,
  ): Promise<WalletSummary> {
    let claimed = false;
    let ciphertext: Buffer | undefined;
    try {
      cancelled(signal);
      await absentDestination(root);
      if (!protection || !(await protection.available()))
        throw new WalletRestoreError(WALLET_RESTORE_ERROR.UNAVAILABLE);
      const recovered = await source();
      cancelled(signal);
      ciphertext = await protection.encrypt(recovered.secret);
      if ((await protection.decrypt(ciphertext)) !== recovered.secret)
        throw new WalletRestoreError(WALLET_RESTORE_ERROR.FAILED);
      cancelled(signal);
      if (!(await protection.available()))
        throw new WalletRestoreError(WALLET_RESTORE_ERROR.UNAVAILABLE);
      await absentDestination(root);
      await ensureWalletRoot(root);
      cancelled(signal);
      await claim(root);
      claimed = true;
      cancelled(signal);
      await syncWalletDirectory(root);
      cancelled(signal);
      await writeRestoredWallet(
        join(root, WALLET.DIRECTORY),
        JSON.stringify({
          format: WALLET.FORMAT,
          provider: protection.provider,
          ciphertext: ciphertext.toString('base64'),
        }),
      );
      cancelled(signal);
      const persisted = await readExistingWallet(root, protection);
      if (
        persisted.status !== WALLET_STATUS.READY ||
        persisted.address !== recovered.address
      )
        throw new WalletRestoreError(WALLET_RESTORE_ERROR.RECOVERY_REQUIRED);
      cancelled(signal);
      return persisted;
    } catch (error) {
      if (claimed)
        throw new WalletRestoreError(WALLET_RESTORE_ERROR.RECOVERY_REQUIRED);
      if (signal?.aborted)
        throw new WalletRestoreError(WALLET_RESTORE_ERROR.CANCELLED);
      if (error instanceof WalletRestoreError || error instanceof BackupError)
        throw error;
      throw new WalletRestoreError(WALLET_RESTORE_ERROR.FAILED);
    } finally {
      ciphertext?.fill(0);
    }
  }
  const exclusive = serialized(restore);
  return {
    async restore(file: Uint8Array, password: string, signal?: AbortSignal) {
      let secret = '';
      const restored = await exclusive(async () => {
        const recovered = await codec.recover(file, password, signal);
        secret = recovered.secret;
        return recovered;
      }, signal);
      return rememberRecoveryFile(
        root,
        protection,
        secret,
        restored,
        signal,
        report,
      );
    },
    install(secret: string, signal?: AbortSignal) {
      return exclusive(
        async () => ({ secret, address: walletAddress(secret) }),
        signal,
      );
    },
  };
}
