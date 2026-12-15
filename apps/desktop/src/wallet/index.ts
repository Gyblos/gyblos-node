// Public testable desktop wallet contracts; importing them never initializes a wallet.
export { createWalletService } from './service';
export { discardUnpublishedWallet } from './files';
export {
  focusExistingWindow,
  prepareWalletProfile,
  waitForWalletBeforeQuit,
} from './lifecycle';
export {
  parseWalletSummary,
  WALLET,
  WALLET_STATUS,
  WALLET_PROVIDER,
} from './model';
export { WALLET_STORE_ERROR, type WalletStoreErrorCode } from './constants';
export { WalletStoreError } from './store-error';
export {
  walletProtection,
  type WalletProtection,
  type SafeStoragePort,
} from './protection';

export { createBackupFlow, type BackupDialogs } from './backup-flow';
export { backupFolderLabel, createBackupLocation } from './backup-location';
export {
  BACKUP_ACTION,
  BACKUP_RESULT,
  BACKUP_FLOW,
  BACKUP_LOCATION_ACTION,
  parseBackupLocation,
  parseBackupRequest,
  parseBackupResult,
} from './backup-flow-model';

export { BACKUP_VERIFICATION } from './constants';

export { copyPublicWalletAddress } from './copy-address';
