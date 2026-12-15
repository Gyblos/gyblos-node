// Creates or reads one protected desktop wallet, returning public metadata only.
// Interrupted or inaccessible records are retained for recovery, never replaced.
import type { Stats } from 'node:fs';
import { lstat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { BACKUP_ERROR } from './backup/constants';
import { BackupError } from './backup/error';
import {
  WALLET,
  WALLET_DIAGNOSTIC_CODES,
  WALLET_DIAGNOSTIC_PHASES,
  WALLET_STATUS,
  WALLET_STORE_ERROR,
  type WalletDiagnosticPhase,
} from './constants';
import type { WalletReport } from './diagnostics';
import {
  alreadyExists,
  discardUnpublishedWallet,
  ensureWalletRoot,
  isMissing,
  readWalletRecord,
  syncWalletDirectory,
  writeNewWallet,
} from './files';
import { createWalletSecret, walletAddress } from './key';
import { walletSummary, type WalletSummary } from './model';
import type { WalletProtection } from './protection';
import { WalletStoreError } from './store-error';
import { createBackupVerification } from './verification';

function encryptedBytes(record: unknown, protection: WalletProtection) {
  if (
    !record ||
    typeof record !== 'object' ||
    Array.isArray(record) ||
    Object.keys(record).sort().join(',') !== 'ciphertext,format,provider' ||
    !('format' in record) ||
    record.format !== WALLET.FORMAT ||
    !('provider' in record) ||
    record.provider !== protection.provider ||
    !('ciphertext' in record) ||
    typeof record.ciphertext !== 'string' ||
    record.ciphertext.length === 0 ||
    record.ciphertext.length > WALLET.MAX_RECORD_BYTES
  )
    throw new WalletStoreError(WALLET_STORE_ERROR.RECORD_INVALID);
  const bytes = Buffer.from(record.ciphertext, 'base64');
  if (bytes.toString('base64') !== record.ciphertext)
    throw new WalletStoreError(WALLET_STORE_ERROR.RECORD_ENCODING);
  return bytes;
}

async function load(directory: string, protection: WalletProtection) {
  const record = await readWalletRecord(directory);
  const secret = await protection.decrypt(encryptedBytes(record, protection));
  return walletSummary(WALLET_STATUS.READY, walletAddress(secret));
}

// Read-only reload for restoration: absence must never initialize another identity.
export async function readExistingWallet(
  root: string,
  protection: WalletProtection,
) {
  return load(join(root, WALLET.DIRECTORY), protection);
}

async function initialize(
  root: string,
  protection: WalletProtection | null,
  report?: WalletReport,
): Promise<WalletSummary> {
  if (!protection) return walletSummary(WALLET_STATUS.UNAVAILABLE);
  const directory = join(root, WALLET.DIRECTORY);
  let existing = false;
  let created = false;
  let creating = false;
  let phase: WalletDiagnosticPhase = WALLET_DIAGNOSTIC_PHASES.PROTECT;
  let claim: Stats | undefined;
  try {
    await ensureWalletRoot(root);
    try {
      await lstat(directory);
      existing = true;
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    if (!(await protection.available()))
      return walletSummary(WALLET_STATUS.UNAVAILABLE);
    if (existing) return await load(directory, protection);
    creating = true;
    const secret = createWalletSecret();
    const address = walletAddress(secret);
    const ciphertext = await protection.encrypt(secret);
    if ((await protection.decrypt(ciphertext)) !== secret)
      throw new WalletStoreError(WALLET_STORE_ERROR.PROTECTION_VERIFICATION);
    const record = JSON.stringify({
      format: WALLET.FORMAT,
      provider: protection.provider,
      ciphertext: ciphertext.toString('base64'),
    });
    phase = WALLET_DIAGNOSTIC_PHASES.PUBLISH;
    // This marker prevents replacement after an interrupted initialization.
    try {
      await mkdir(directory, { mode: WALLET.PRIVATE_DIRECTORY });
    } catch (error) {
      if (!alreadyExists(error)) throw error;
      creating = false;
      existing = true;
      return await load(directory, protection);
    }
    existing = true;
    created = true;
    claim = await lstat(directory);
    await syncWalletDirectory(root);
    await writeNewWallet(directory, record);
    phase = WALLET_DIAGNOSTIC_PHASES.VERIFY;
    const persisted = await load(directory, protection);
    if (persisted.address !== address)
      throw new WalletStoreError(WALLET_STORE_ERROR.IDENTITY_MISMATCH);
    return persisted;
  } catch {
    if (creating) report?.(phase, WALLET_DIAGNOSTIC_CODES.CREATE_FAILED);
    const discarded =
      created && claim
        ? await discardUnpublishedWallet(directory, claim).then(
            () => true,
            () => false,
          )
        : false;
    if (created && !discarded)
      report?.(
        WALLET_DIAGNOSTIC_PHASES.CLEANUP,
        WALLET_DIAGNOSTIC_CODES.CLEANUP_FAILED,
      );
    return walletSummary(
      existing && !discarded
        ? WALLET_STATUS.RECOVERY_REQUIRED
        : WALLET_STATUS.UNAVAILABLE,
    );
  }
}

export function createWalletService(
  root: string,
  protection: WalletProtection | null,
  prepared?: Promise<WalletSummary>,
  report?: WalletReport,
) {
  // A supplied startup identity disables all lazy initialization for secret reads.
  let pending: Promise<WalletSummary> | undefined = prepared;
  const identity = () => (pending ??= initialize(root, protection, report));
  async function withSecret<T>(
    consume: (secret: string, address: string) => Promise<T>,
  ) {
    const current = await identity();
    if (
      !protection ||
      current.status !== WALLET_STATUS.READY ||
      !current.address ||
      !(await protection.available())
    )
      throw new BackupError(BACKUP_ERROR.INVALID_INPUT);
    const record = await readWalletRecord(join(root, WALLET.DIRECTORY));
    const secret = await protection.decrypt(encryptedBytes(record, protection));
    if (walletAddress(secret) !== current.address)
      throw new BackupError(BACKUP_ERROR.IDENTITY);
    return consume(secret, current.address);
  }
  const verification = createBackupVerification(root, protection, withSecret);
  return {
    async summary() {
      const current = await identity();
      return {
        ...current,
        backupVerified:
          current.status === WALLET_STATUS.READY &&
          (await verification.verified()),
      };
    },
    withSecret,
    rememberBackup: verification.remember,
  };
}
