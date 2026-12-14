// Defers protected custody until explicitly approved; serializes wallet operations.
import type { HomeEnvironment } from '@gyblos/config/home';

import { readBackupFile } from './backup-files';
import type { BackupDialogs } from './backup-flow';
import { BACKUP_RESULT, type BackupResult } from './backup-flow-model';
import { WALLET_LIBRARY_ERROR, WALLET_STATUS } from './constants';
import { copyPublicWalletAddress } from './copy-address';
import type { WalletReport } from './diagnostics';
import { createWalletLibrary, WalletLibraryError } from './library';
import {
  failedWalletCollection,
  prepareDesktopWallet,
  readWalletCollection,
  unlockExistingWallet,
} from './prepare';
import { exportWalletPrivateKey } from './private-key';
import type { WalletProtection } from './protection';
import {
  parseActiveBackupRequest,
  parseWalletSettingsRequest,
  unavailableCollection,
  WALLET_SETTINGS_ACTION,
  WALLET_SETTINGS_RESULT,
  type WalletCollection,
  type WalletSettingsRequest,
  type WalletSettingsResult,
} from './settings-model';

async function restoreFromDialog(
  library: ReturnType<typeof createWalletLibrary>,
  dialogs: BackupDialogs,
  request: Extract<
    WalletSettingsRequest,
    { action: typeof WALLET_SETTINGS_ACTION.RESTORE }
  >,
  signal: AbortSignal,
): Promise<WalletSettingsResult> {
  const path = await dialogs.select();
  if (!path || signal.aborted) return WALLET_SETTINGS_RESULT.CANCELLED;
  const bytes = await readBackupFile(path);
  try {
    if (signal.aborted) return WALLET_SETTINGS_RESULT.CANCELLED;
    await library.restore(bytes, request.password, signal);
    return WALLET_SETTINGS_RESULT.RESTORED;
  } finally {
    bytes.fill(0);
  }
}
function operationFailure(
  error: unknown,
  signal: AbortSignal,
): WalletSettingsResult {
  if (signal.aborted) return WALLET_SETTINGS_RESULT.CANCELLED;
  if (error instanceof WalletLibraryError) {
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
    this.library = createWalletLibrary(root, protection);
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
      const value = await readWalletCollection(this.root, this.protection);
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
    if (this.current.wallet.status !== WALLET_STATUS.READY)
      return WALLET_SETTINGS_RESULT.UNAVAILABLE;
    try {
      let result: WalletSettingsResult;
      if (request.action === WALLET_SETTINGS_ACTION.SELECT) {
        await this.library.select(request.address, this.signal);
        result = WALLET_SETTINGS_RESULT.SELECTED;
      } else
        result = await restoreFromDialog(
          this.library,
          this.dialogs,
          request,
          this.signal,
        );
      await this.reload();
      return result;
    } catch (error) {
      const result = operationFailure(error, this.signal);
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
  async activate(): Promise<WalletCollection> {
    if (this.signal.aborted) return unavailableCollection();
    if (this.current.wallet.status === WALLET_STATUS.READY)
      return this.collection();
    await this.startup?.catch(() => {});
    if (this.signal.aborted) return unavailableCollection();
    const settled = await this.collection();
    if (settled.wallet.status === WALLET_STATUS.READY) return settled;
    return this.shared(() => this.prepare());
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
  private async prepare() {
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
