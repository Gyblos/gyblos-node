// Owns the sanitized backup interaction contract; no Node or secret imports.
import {
  BACKUP_ACTION,
  BACKUP_FLOW,
  BACKUP_LOCATION_ACTION,
  BACKUP_RESULT,
} from './constants';

export {
  BACKUP_ACTION,
  BACKUP_RESULT,
  BACKUP_FLOW,
  BACKUP_LOCATION_ACTION,
} from './constants';

export type BackupAction = (typeof BACKUP_ACTION)[keyof typeof BACKUP_ACTION];
export type BackupResult = (typeof BACKUP_RESULT)[keyof typeof BACKUP_RESULT];
export type BackupLocationAction =
  (typeof BACKUP_LOCATION_ACTION)[keyof typeof BACKUP_LOCATION_ACTION];
export interface BackupLocation {
  folder: string;
  saved: string | null;
}
export interface BackupRequest {
  action: BackupAction;
  password: string;
}
export function parseBackupRequest(value: unknown): BackupRequest | null {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !== 'action,password' ||
    !('action' in value) ||
    !('password' in value) ||
    typeof value.password !== 'string' ||
    value.password.length < BACKUP_FLOW.MIN_PASSWORD_CHARACTERS ||
    new TextEncoder().encode(value.password).length >
      BACKUP_FLOW.MAX_PASSWORD_BYTES
  )
    return null;
  const action = Object.values(BACKUP_ACTION).find(
    (item) => item === value.action,
  );
  return action ? { action, password: value.password } : null;
}
export function parseBackupResult(value: unknown): BackupResult {
  return (
    Object.values(BACKUP_RESULT).find((item) => item === value) ??
    BACKUP_RESULT.FAILED
  );
}
export function displayLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= BACKUP_FLOW.MAX_LABEL_CHARACTERS &&
    !/^([/\\~]|[A-Za-z]:)/.test(value) &&
    !value.includes('\\')
  );
}
export function parseBackupLocation(value: unknown): BackupLocation | null {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !== 'folder,saved' ||
    !('folder' in value) ||
    !('saved' in value) ||
    !displayLabel(value.folder) ||
    (value.saved !== null && !displayLabel(value.saved))
  )
    return null;
  return { folder: value.folder, saved: value.saved };
}
export function parseBackupLocationAction(
  value: unknown,
): BackupLocationAction | null {
  return (
    Object.values(BACKUP_LOCATION_ACTION).find((item) => item === value) ?? null
  );
}
