// Coordinates explicitly approved local backup operations in the host process.
// Returns status only: no paths, private keys, ciphertext or decrypted data cross IPC.
import { readBackupFile, writeNewRecoveryFile } from './backup-files';
import {
  BACKUP_ACTION,
  BACKUP_RESULT,
  parseBackupRequest,
  type BackupResult,
} from './backup-flow-model';
import { createBackupCodec } from './backup/index';
import type { createWalletService } from './service';

export interface BackupDialogs {
  approve(): Promise<boolean>;
  save(): Promise<string | null>;
  saved?(path: string): void;
  select(): Promise<string | null>;
}
export function createBackupFlow(
  wallet: ReturnType<typeof createWalletService>,
  dialogs: BackupDialogs,
  signal: AbortSignal,
) {
  const codec = createBackupCodec();
  let pending: Promise<BackupResult> | undefined;
  async function open(path: string, password: string) {
    const summary = await wallet.summary();
    if (!summary.address) return null;
    const bytes = await readBackupFile(path);
    try {
      return await codec.open(bytes, password, summary.address, signal);
    } finally {
      bytes.fill(0);
    }
  }
  async function remember(secret: string, stopped: () => boolean) {
    if (stopped()) return BACKUP_RESULT.CANCELLED;
    await wallet.rememberBackup(secret, signal);
    return BACKUP_RESULT.VERIFIED;
  }
  async function execute(value: unknown): Promise<BackupResult> {
    const request = parseBackupRequest(value);
    if (!request) return BACKUP_RESULT.FAILED;
    const stopped = () => signal.aborted;
    try {
      if (stopped() || !(await dialogs.approve()) || stopped())
        return BACKUP_RESULT.CANCELLED;
      const path =
        request.action === BACKUP_ACTION.CREATE
          ? await dialogs.save()
          : await dialogs.select();
      if (!path || stopped()) return BACKUP_RESULT.CANCELLED;
      if (request.action === BACKUP_ACTION.VERIFY) {
        const secret = await open(path, request.password);
        if (secret === null) return BACKUP_RESULT.FAILED;
        return await remember(secret, stopped);
      }
      const encrypted = await wallet.withSecret((secret) =>
        codec.seal(secret, request.password, signal),
      );
      let written: string;
      try {
        if (stopped()) return BACKUP_RESULT.CANCELLED;
        written = await writeNewRecoveryFile(path, encrypted);
      } finally {
        encrypted.fill(0);
      }
      if (stopped()) return BACKUP_RESULT.CANCELLED;
      const secret = await open(written, request.password).catch(() => null);
      if (stopped()) return BACKUP_RESULT.CANCELLED;
      if (secret === null) return BACKUP_RESULT.CHECK_FAILED;
      const result = await remember(secret, stopped);
      if (result === BACKUP_RESULT.VERIFIED) dialogs.saved?.(written);
      return result;
    } catch {
      return stopped() ? BACKUP_RESULT.CANCELLED : BACKUP_RESULT.FAILED;
    }
  }
  return {
    run(value: unknown): Promise<BackupResult> {
      if (pending) return Promise.resolve(BACKUP_RESULT.BUSY);
      pending = execute(value).finally(() => {
        pending = undefined;
      });
      return pending;
    },
    async settled() {
      await pending;
    },
  };
}
