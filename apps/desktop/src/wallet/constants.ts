// Canonical desktop wallet states and local record limits; no payment policy.
import {
  DIAGNOSTIC_LEVELS,
  type DiagnosticLevel,
} from '@gyblos/runtime/constants';

import { BACKUP } from './backup/constants';

export const WALLET_STATUS = {
  LOCKED: 'locked',
  LOADING: 'loading',
  READY: 'ready',
  UNAVAILABLE: 'unavailable',
  RECOVERY_REQUIRED: 'recovery-required',
} as const;
export const WALLET_PRIVATE_KEY = {
  CONFIRM_TITLE: 'Show private key?',
  WARNING:
    'Anyone with this key can take all the money in this wallet. Gyblos never asks for it.',
  ACCEPT: 'Show key',
  CANCEL: 'Cancel',
  STATUS: { SHOWN: 'shown', CANCELLED: 'cancelled', FAILED: 'failed' },
} as const;
export const WALLET = {
  CHANNEL: 'desktop:wallet-status',
  COPY_CHANNEL: 'desktop:wallet-copy-address',
  GUIDE_CHANNEL: 'desktop:wallet-guide',
  PRIVATE_KEY_CHANNEL: 'desktop:wallet-private-key',
  COPY_PRIVATE_KEY_CHANNEL: 'desktop:wallet-copy-private-key',
  GUIDE_URL: 'https://docs.gyblos.com/en/buyers/desktop-app#first-open',
  DIRECTORY: 'wallet-v1',
  RECORD: 'wallet.enc',
  STAGING: 'wallet.pending',
  FORMAT: 1,
  MAX_RECORD_BYTES: 16384,
  MAX_SECRET_BYTES: 1024,
  PRIVATE_DIRECTORY: 0o700,
  PRIVATE_FILE: 0o600,
  PERMISSION_MASK: 0o777,
  APP_NAME: 'Gyblos',
  PROFILE: 'gyblos-desktop',
  ROOT: 'gyblos-wallet',
} as const;
export const WALLET_PROVIDER = {
  MAC: 'macos-keychain',
  LINUX: 'linux-secret-store',
} as const;
export type WalletProvider =
  (typeof WALLET_PROVIDER)[keyof typeof WALLET_PROVIDER];

// Pinned Chromium compatibility parameters, not wallet credentials. Public weak
// passwords must never be accepted as local custody, even with a secure backend.
export const STORAGE_CBC = {
  MAC_PREFIX: 'v10',
  LINUX_PREFIX: 'v11',
  PREFIX_BYTES: 3,
  ALGORITHM: 'aes-128-cbc',
  KEY_BYTES: 16,
  IV_BYTES: 16,
  IV_BYTE: 32,
  LEGACY_SALT: 'saltysalt',
  LEGACY_ITERATIONS: 1,
  LEGACY_DIGEST: 'sha1',
  LEGACY_PASSWORDS: ['', 'peanuts'],
} as const;

export const BACKUP_ACTION = { CREATE: 'create', VERIFY: 'verify' } as const;
export const BACKUP_RESULT = {
  VERIFIED: 'verified',
  CHECK_FAILED: 'check-failed',
  CANCELLED: 'cancelled',
  FAILED: 'failed',
  BUSY: 'busy',
} as const;
export const BACKUP_FLOW = {
  CHANNEL: 'desktop:wallet-backup',
  MIN_PASSWORD_CHARACTERS: 12,
  MAX_PASSWORD_BYTES: BACKUP.MAX_PASSWORD_BYTES,
  FILENAME: 'gyblos-recovery-file.json',
  LOCATION_CHANNEL: 'desktop:wallet-backup-location',
  HOME_LABEL: 'Home folder',
  ROOT_LABEL: 'Selected folder',
  MAX_LABEL_CHARACTERS: 255,
  MAX_NUMBERED_FILES: 99,
} as const;
export const BACKUP_LOCATION_ACTION = {
  READ: 'read',
  CHANGE: 'change',
} as const;

export const WALLET_STORE_ERROR = {
  STORAGE_INVALID: 'WALLET_STORE_STORAGE_INVALID',
  STORAGE_PERMISSIONS: 'WALLET_STORE_STORAGE_PERMISSIONS',
  STORAGE_REPLACED: 'WALLET_STORE_STORAGE_REPLACED',
  STORAGE_UNEXPECTED: 'WALLET_STORE_STORAGE_UNEXPECTED',
  RECORD_SIZE: 'WALLET_STORE_RECORD_SIZE',
  RECORD_INVALID: 'WALLET_STORE_RECORD_INVALID',
  RECORD_ENCODING: 'WALLET_STORE_RECORD_ENCODING',
  SECRET_INVALID: 'WALLET_STORE_SECRET_INVALID',
  PROFILE_INVALID: 'WALLET_STORE_PROFILE_INVALID',
  PROTECTION_UNAVAILABLE: 'WALLET_STORE_PROTECTION_UNAVAILABLE',
  PROTECTION_VERIFICATION: 'WALLET_STORE_PROTECTION_VERIFICATION',
  CIPHERTEXT_UNSUPPORTED: 'WALLET_STORE_CIPHERTEXT_UNSUPPORTED',
  CIPHERTEXT_WEAK: 'WALLET_STORE_CIPHERTEXT_WEAK',
  CIPHERTEXT_NOT_CURRENT: 'WALLET_STORE_CIPHERTEXT_NOT_CURRENT',
  IDENTITY_MISMATCH: 'WALLET_STORE_IDENTITY_MISMATCH',
} as const;
export type WalletStoreErrorCode =
  (typeof WALLET_STORE_ERROR)[keyof typeof WALLET_STORE_ERROR];
export const WALLET_STORE_ERROR_MESSAGES: Record<WalletStoreErrorCode, string> =
  {
    [WALLET_STORE_ERROR.STORAGE_INVALID]: 'Invalid wallet storage.',
    [WALLET_STORE_ERROR.STORAGE_PERMISSIONS]:
      'Invalid wallet storage permissions.',
    [WALLET_STORE_ERROR.STORAGE_REPLACED]: 'Invalid wallet storage.',
    [WALLET_STORE_ERROR.STORAGE_UNEXPECTED]: 'Invalid wallet storage.',
    [WALLET_STORE_ERROR.RECORD_SIZE]: 'Invalid wallet record size.',
    [WALLET_STORE_ERROR.RECORD_INVALID]: 'Invalid protected wallet record.',
    [WALLET_STORE_ERROR.RECORD_ENCODING]: 'Invalid wallet encoding.',
    [WALLET_STORE_ERROR.SECRET_INVALID]: 'Invalid local wallet.',
    [WALLET_STORE_ERROR.PROFILE_INVALID]: 'Invalid desktop profile.',
    [WALLET_STORE_ERROR.PROTECTION_UNAVAILABLE]:
      'Protected wallet storage unavailable.',
    [WALLET_STORE_ERROR.PROTECTION_VERIFICATION]:
      'Wallet encryption verification failed.',
    [WALLET_STORE_ERROR.CIPHERTEXT_UNSUPPORTED]:
      'Unsupported protected wallet ciphertext.',
    [WALLET_STORE_ERROR.CIPHERTEXT_WEAK]: 'Weak protected wallet ciphertext.',
    [WALLET_STORE_ERROR.CIPHERTEXT_NOT_CURRENT]:
      'Protected wallet key requires recovery.',
    [WALLET_STORE_ERROR.IDENTITY_MISMATCH]: 'Wallet identity mismatch.',
  };

export const WALLET_RESTORE_ERROR = {
  DESTINATION_EXISTS: 'WALLET_RESTORE_DESTINATION_EXISTS',
  UNAVAILABLE: 'WALLET_RESTORE_UNAVAILABLE',
  CANCELLED: 'WALLET_RESTORE_CANCELLED',
  BUSY: 'WALLET_RESTORE_BUSY',
  FAILED: 'WALLET_RESTORE_FAILED',
  RECOVERY_REQUIRED: 'WALLET_RESTORE_RECOVERY_REQUIRED',
} as const;
export type WalletRestoreErrorCode =
  (typeof WALLET_RESTORE_ERROR)[keyof typeof WALLET_RESTORE_ERROR];

export const SETUP_ACTION = {
  STATUS: 'status',
  CREATE: 'create',
  RESTORE: 'restore',
  CONTINUE: 'continue',
} as const;
export const SETUP_STATUS = {
  CHOICE: 'choice',
  RESTORED: 'restored',
  COMPLETE: 'complete',
  BLOCKED: 'blocked',
} as const;
export const SETUP_ERROR = {
  FAILED: 'failed',
  BUSY: 'busy',
  EXISTING: 'existing',
  RECOVERY_REQUIRED: 'recovery-required',
} as const;
export const WALLET_SETUP = { CHANNEL: 'desktop:wallet-setup' } as const;

export const BACKUP_VERIFICATION = {
  VERSION: 1,
  RECORD: 'backup-verified.enc',
  DOMAIN: 'gyblos-desktop-backup-verification-v1',
  MAC_ALGORITHM: 'sha256',
  MAX_PLAINTEXT_BYTES: 1024,
} as const;

export const WALLET_LIBRARY_ERROR = {
  EXISTS: 'WALLET_LIBRARY_EXISTS',
  CANCELLED: 'WALLET_LIBRARY_CANCELLED',
  BUSY: 'WALLET_LIBRARY_BUSY',
  RECOVERY_REQUIRED: 'WALLET_LIBRARY_RECOVERY_REQUIRED',
  UNAVAILABLE: 'WALLET_LIBRARY_UNAVAILABLE',
} as const;
export const WALLET_LIBRARY = {
  VERSION: 1,
  DOMAIN: 'gyblos-desktop-wallet-selection-v1',
  MAC_ALGORITHM: 'sha256',
  MAX_IDENTITIES: 64,
  MAX_ACTIVE_BYTES: 2048,
  OWNER_RECORD_MAX_BYTES: 16,
  LEGACY_LOCK_GRACE_MS: 10 * 60 * 1000,
} as const;

export const WALLET_SETTINGS_ACTION = {
  RESTORE: 'restore',
  SELECT: 'select',
} as const;
export const WALLET_SETTINGS_RESULT = {
  RESTORED: 'restored',
  SELECTED: 'selected',
  CANCELLED: 'cancelled',
  BUSY: 'busy',
  EXISTS: 'exists',
  FAILED: 'failed',
  UNAVAILABLE: 'unavailable',
  RECOVERY_REQUIRED: 'recovery-required',
} as const;
export const WALLET_SETTINGS = {
  PRESENCE_CHANNEL: 'desktop:wallet-presence',
  UNLOCK_CHANNEL: 'desktop:wallet-unlock',
  CHOOSE_CHANNEL: 'desktop:wallet-choose-recovery',
  DISCARD_CHANNEL: 'desktop:wallet-discard-recovery',
  ACTIVATE_CHANNEL: 'desktop:wallet-activate',
  CHANNEL: 'desktop:wallet-settings',
  COLLECTION_CHANNEL: 'desktop:wallet-collection',
  CHANGED_CHANNEL: 'desktop:wallet-changed',
} as const;

export const WALLET_DIAGNOSTICS = {
  component: 'desktop-wallet',
  operation: 'create',
} as const;
export const WALLET_UNLOCK_DIAGNOSTICS = {
  component: WALLET_DIAGNOSTICS.component,
  operation: 'unlock',
} as const;
export const WALLET_RESTORE_DIAGNOSTICS = {
  component: WALLET_DIAGNOSTICS.component,
  operation: 'restore',
} as const;
export const WALLET_DIAGNOSTIC_PHASES = {
  PROTECT: 'protect',
  PUBLISH: 'publish',
  VERIFY: 'verify',
  CLEANUP: 'cleanup',
  LOCK: 'lock',
  READ: 'read',
} as const;
export const WALLET_DIAGNOSTIC_CODES = {
  CREATE_FAILED: 'WALLET_CREATE_FAILED',
  CLEANUP_FAILED: 'WALLET_CREATE_CLEANUP_FAILED',
  LOCK_CLEANUP_FAILED: 'WALLET_LIBRARY_CLEANUP_FAILED',
  LOCK_OWNER_INVALID: 'WALLET_LIBRARY_OWNER_INVALID',
  AUTO_UNLOCK_FAILED: 'WALLET_AUTO_UNLOCK_FAILED',
  BACKUP_RECORD_FAILED: 'WALLET_BACKUP_RECORD_FAILED',
} as const;
export type WalletDiagnosticPhase =
  (typeof WALLET_DIAGNOSTIC_PHASES)[keyof typeof WALLET_DIAGNOSTIC_PHASES];
export type WalletDiagnosticCode =
  (typeof WALLET_DIAGNOSTIC_CODES)[keyof typeof WALLET_DIAGNOSTIC_CODES];
export const WALLET_DIAGNOSTIC_CODE_LEVELS: Record<
  WalletDiagnosticCode,
  DiagnosticLevel
> = {
  [WALLET_DIAGNOSTIC_CODES.CREATE_FAILED]: DIAGNOSTIC_LEVELS.WARN,
  [WALLET_DIAGNOSTIC_CODES.CLEANUP_FAILED]: DIAGNOSTIC_LEVELS.ERROR,
  [WALLET_DIAGNOSTIC_CODES.LOCK_CLEANUP_FAILED]: DIAGNOSTIC_LEVELS.ERROR,
  [WALLET_DIAGNOSTIC_CODES.LOCK_OWNER_INVALID]: DIAGNOSTIC_LEVELS.WARN,
  [WALLET_DIAGNOSTIC_CODES.AUTO_UNLOCK_FAILED]: DIAGNOSTIC_LEVELS.WARN,
  [WALLET_DIAGNOSTIC_CODES.BACKUP_RECORD_FAILED]: DIAGNOSTIC_LEVELS.WARN,
};
