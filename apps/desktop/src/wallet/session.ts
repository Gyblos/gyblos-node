import { basename } from 'node:path';

import type { HomeEnvironment } from '@gyblos/config/home';

import { readBackupFile } from './backup-files';
import type { BackupDialogs } from './backup-flow';
import { BACKUP_RESULT, type BackupResult } from './backup-flow-model';
import { adoptBuyerKey } from './buyer-key';
import { WALLET_LIBRARY_ERROR, WALLET_STATUS } from './constants';
import { copyPublicWalletAddress } from './copy-address';
import type { WalletReport } from './diagnostics';
import { createWalletLibrary, WalletLibraryError } from './library';
import {
  emptyRoot,
  failedWalletCollection,
  prepareDesktopWallet,
  readWalletCollection,
  unlockExistingWallet,
  walletPresence,
} from './prepare';
import { exportWalletPrivateKey } from './private-key';
import type { WalletProtection } from './protection';
import {
  createWalletRestorer,
  WALLET_RESTORE_ERROR,
  WalletRestoreError,
} from './restore';
import {
  parseActiveBackupRequest,
  parseWalletSettingsRequest,
  unavailableCollection,
  WALLET_SETTINGS_ACTION,
  WALLET_SETTINGS_RESULT,
  type WalletCollection,
  type WalletSettingsResult,
} from './settings-model';

function operationFailure(
  error: unknown,
  signal: AbortSignal,
): WalletSettingsResult {
  if (signal.aborted) return WALLET_SETTINGS_RESULT.CANCELLED;
  if (error instanceof WalletRestoreError) {
    if (error.code === WALLET_RESTORE_ERROR.UNAVAILABLE)
      return WALLET_SETTINGS_RESULT.UNAVAILABLE;
    if (
      error.code === WALLET_RESTORE_ERROR.RECOVERY_REQUIRED ||
      error.code === WALLET_RESTORE_ERROR.DESTINATION_EXISTS
    )
      return WALLET_SETTINGS_RESULT.RECOVERY_REQUIRED;
  }
  if (error instanceof WalletLibraryError) {
    if (error.code === WALLET_LIBRARY_ERROR.UNAVAILABLE)
      return WALLET_SETTINGS_RESULT.UNAVAILABLE;
    if (error.code === WALLET_LIBRARY_ERROR.EXISTS)
      return WALLET_SETTINGS_RESULT.EXISTS;
    if (error.code === WALLET_LIBRARY_ERROR.BUSY)
      return WALLET_SETTINGS_RESULT.BUSY;
  }
  return WALLET_SETTINGS_RESULT.FAILED;
}
interface PayingOptions {
  buyer?: HomeEnvironment;
  changed?(): Promise<unknown>;
}
class DesktopWalletSession {
  private readonly library;
  private selectedFile?: Buffer;
  private choice = 0;
  hasStoredWallet() {
    return walletPresence(this.root);
  }
  discardRecovery() {
    this.choice++;
    this.selectedFile?.fill(0);
    this.selectedFile = undefined;
  }
  chooseRecovery() {
    const start = this.choice;
    return this.exclusive<string | null | false>(false, null, async () => {
      if (start !== this.choice) return null;
      this.discardRecovery();
      const choice = this.choice;
      try {
        const path = await this.dialogs.select();
        if (!path || this.signal.aborted || choice !== this.choice) return null;
        const bytes = await readBackupFile(path);
        if (this.signal.aborted || choice !== this.choice) {
          bytes.fill(0);
          return null;
        }
        this.selectedFile = bytes;
        return basename(path);
      } catch {
        return false;
      }
    });
  }
  private async restore(password: string) {
    const bytes = this.selectedFile;
    if (!bytes) return WALLET_SETTINGS_RESULT.FAILED;
    const signal = this.signal;
    if (this.current.wallet.status === WALLET_STATUS.READY) {
      await this.library.restore(bytes, password, signal);
    } else {
      if (
        this.current.wallet.status !== WALLET_STATUS.LOCKED ||
        (await this.hasStoredWallet()) !== false
      )
        return WALLET_SETTINGS_RESULT.UNAVAILABLE;
      if (!(await this.approveAccess()) || signal.aborted)
        return WALLET_SETTINGS_RESULT.CANCELLED;
      if (!this.protection || !(await emptyRoot(this.root)))
        return WALLET_SETTINGS_RESULT.UNAVAILABLE;
      await createWalletRestorer(
        this.root,
        this.protection,
        this.report,
      ).restore(bytes, password, signal);
      if (
        this.paying.buyer &&
        !(await adoptBuyerKey(
          this.root,
          this.protection,
          this.paying.buyer,
          signal,
          this.report,
          true,
        ).catch(() => false))
      )
        throw new WalletRestoreError(WALLET_RESTORE_ERROR.RECOVERY_REQUIRED);
    }
    this.discardRecovery();
    return WALLET_SETTINGS_RESULT.RESTORED;
  }
  private pending: Promise<unknown> | undefined;
  private activation: Promise<WalletCollection> | undefined;
  private unlockAttempted = false;
  private startup: Promise<WalletCollection> | undefined;
  private current = unavailableCollection(WALLET_STATUS.LOCKED);
  constructor(
    private readonly root: string,
    private readonly protection: WalletProtection | null,
    private readonly dialogs: BackupDialogs,
    private readonly signal: AbortSignal,
    private readonly approveAccess: () => Promise<boolean> = async () => false,
    private readonly paying: PayingOptions = {},
    private readonly report?: WalletReport,
  ) {
    signal.addEventListener('abort', () => this.discardRecovery(), {
      once: true,
    });
    this.library = createWalletLibrary(root, protection, report);
  }
  private async notify<T>(operation: Promise<T>) {
    try {
      return await operation;
    } finally {
      if (!this.signal.aborted) await this.paying.changed?.().catch(() => {});
    }
  }
  private async reload() {
    if (this.signal.aborted) return unavailableCollection();
    try {
      const value = await readWalletCollection(
        this.root,
        this.protection,
        this.report,
      );
      this.current = this.signal.aborted ? unavailableCollection() : value;
    } catch (error) {
      this.current = this.signal.aborted
        ? unavailableCollection()
        : failedWalletCollection(error);
    }
    return this.current;
  }
  private exclusive<T>(busy: T, cancelled: T, execute: () => Promise<T>) {
    if (this.signal.aborted) return Promise.resolve(cancelled);
    if (this.pending) return Promise.resolve(busy);
    const operation = Promise.resolve()
      .then(() => (this.signal.aborted ? cancelled : execute()))
      .finally(() => {
        this.pending = undefined;
      });
    this.pending = operation;
    return operation;
  }
  private async manage(value: unknown): Promise<WalletSettingsResult> {
    const request = parseWalletSettingsRequest(value);
    if (!request) return WALLET_SETTINGS_RESULT.FAILED;
    if (this.signal.aborted) return WALLET_SETTINGS_RESULT.CANCELLED;
    if (
      this.current.wallet.status !== WALLET_STATUS.READY &&
      (request.action !== WALLET_SETTINGS_ACTION.RESTORE ||
        this.current.wallet.status !== WALLET_STATUS.LOCKED)
    )
      return WALLET_SETTINGS_RESULT.UNAVAILABLE;
    try {
      let result: WalletSettingsResult;
      if (request.action === WALLET_SETTINGS_ACTION.SELECT) {
        await this.library.select(request.address, this.signal);
        result = WALLET_SETTINGS_RESULT.SELECTED;
      } else result = await this.restore(request.password);
      if (
        result === WALLET_SETTINGS_RESULT.RESTORED ||
        result === WALLET_SETTINGS_RESULT.SELECTED
      ) {
        const view = await this.reload();
        if (view.wallet.status !== WALLET_STATUS.READY) {
          if (this.signal.aborted) return WALLET_SETTINGS_RESULT.CANCELLED;
          this.current = unavailableCollection(WALLET_STATUS.RECOVERY_REQUIRED);
          return WALLET_SETTINGS_RESULT.RECOVERY_REQUIRED;
        }
      }
      return result;
    } catch (error) {
      const result = operationFailure(error, this.signal);
      if (result === WALLET_SETTINGS_RESULT.RECOVERY_REQUIRED) {
        this.discardRecovery();
        this.current = unavailableCollection(WALLET_STATUS.RECOVERY_REQUIRED);
        return result;
      }
      if (this.current.wallet.status === WALLET_STATUS.READY)
        await this.reload();
      return result;
    }
  }
  private async executeBackup(value: unknown): Promise<BackupResult> {
    const request = parseActiveBackupRequest(value);
    if (!request) return BACKUP_RESULT.FAILED;
    if (this.signal.aborted) return BACKUP_RESULT.CANCELLED;
    if (this.current.wallet.status !== WALLET_STATUS.READY)
      return BACKUP_RESULT.FAILED;
    try {
      return await this.library.backup(
        request.address,
        { action: request.action, password: request.password },
        this.dialogs,
        this.signal,
      );
    } catch {
      return this.signal.aborted
        ? BACKUP_RESULT.CANCELLED
        : BACKUP_RESULT.FAILED;
    } finally {
      await this.reload();
    }
  }
  collection(): Promise<WalletCollection> {
    // Passive status never decrypts, even after the wallet was activated.
    return Promise.resolve(
      this.signal.aborted ? unavailableCollection() : this.current,
    );
  }
  async summary() {
    return (await this.collection()).wallet;
  }
  snapshot() {
    return this.signal.aborted
      ? unavailableCollection().wallet
      : this.current.wallet;
  }
  unlockExisting(): Promise<WalletCollection> {
    if (
      this.unlockAttempted ||
      this.signal.aborted ||
      this.current.wallet.status === WALLET_STATUS.READY
    )
      return this.collection();
    this.unlockAttempted = true;
    this.startup = this.shared(() => this.unlockStored());
    return this.startup;
  }
  async activate(existingOnly = false): Promise<WalletCollection> {
    if (this.signal.aborted) return unavailableCollection();
    if (this.current.wallet.status === WALLET_STATUS.READY)
      return this.collection();
    await this.startup?.catch(() => {});
    if (this.signal.aborted) return unavailableCollection();
    const settled = await this.collection();
    if (settled.wallet.status === WALLET_STATUS.READY) return settled;
    return this.shared(() => this.prepare(existingOnly));
  }
  private shared(task: () => Promise<WalletCollection>) {
    this.activation ??= this.notify(
      this.exclusive(this.current, unavailableCollection(), task),
    ).finally(() => {
      this.activation = undefined;
    });
    return this.activation;
  }
  private async unlockStored() {
    const value = await unlockExistingWallet(
      this.root,
      this.protection,
      this.signal,
      this.paying.buyer,
      this.report,
    );
    this.current = this.signal.aborted
      ? unavailableCollection()
      : (value ?? unavailableCollection(WALLET_STATUS.LOCKED));
    return this.current;
  }
  async payingKey(address: string) {
    await this.pending?.catch(() => {});
    return this.exclusive(null, null, async () => {
      if (this.current.wallet.status !== WALLET_STATUS.READY) return null;
      try {
        return await this.library.payingKey(address, this.signal);
      } catch {
        return null;
      }
    });
  }
  async privateKey() {
    await this.pending?.catch(() => {});
    return this.exclusive(null, null, async () => {
      const { status, address } = this.current.wallet;
      if (status !== WALLET_STATUS.READY || !address) return null;
      try {
        const pair = await this.library.payingKey(address, this.signal);
        try {
          return exportWalletPrivateKey(pair, address);
        } finally {
          pair.fill(0);
        }
      } catch {
        return null;
      }
    });
  }
  private async prepare(existingOnly: boolean) {
    try {
      if (!(await this.approveAccess()) || this.signal.aborted)
        return this.signal.aborted ? unavailableCollection() : this.current;
      this.current = unavailableCollection(WALLET_STATUS.LOADING);
      const value = await prepareDesktopWallet(
        this.root,
        this.protection,
        this.signal,
        this.paying.buyer,
        this.report,
        existingOnly,
      );
      this.current = this.signal.aborted ? unavailableCollection() : value;
    } catch {
      this.current = unavailableCollection();
    }
    return this.current;
  }
  run(value: unknown) {
    return this.notify(
      this.exclusive(
        WALLET_SETTINGS_RESULT.BUSY,
        WALLET_SETTINGS_RESULT.CANCELLED,
        () => this.manage(value),
      ),
    );
  }
  backup(value: unknown) {
    return this.exclusive(BACKUP_RESULT.BUSY, BACKUP_RESULT.CANCELLED, () =>
      this.executeBackup(value),
    );
  }
  copy(args: readonly unknown[], writeText: (text: string) => void) {
    return this.exclusive(false, false, async () => {
      return copyPublicWalletAddress(this.current.wallet, args, writeText);
    });
  }
  async settled() {
    await this.pending;
  }
}
export function createDesktopWalletSession(
  root: string,
  protection: WalletProtection | null,
  dialogs: BackupDialogs,
  signal: AbortSignal,
  approveAccess?: () => Promise<boolean>,
  paying?: PayingOptions,
  report?: WalletReport,
) {
  return new DesktopWalletSession(
    root,
    protection,
    dialogs,
    signal,
    approveAccess,
    paying,
    report,
  );
}
