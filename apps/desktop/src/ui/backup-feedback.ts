// Derives inline backup guidance from the existing bounded host request contract.
import {
  BACKUP_ACTION,
  BACKUP_FLOW,
  BACKUP_RESULT,
  parseBackupRequest,
  type BackupAction,
} from '../wallet/backup-flow-model';

const FEEDBACK = {
  MINIMUM: `Use at least ${BACKUP_FLOW.MIN_PASSWORD_CHARACTERS} characters.`,
  TOO_LONG: `This password is too long. Use no more than ${BACKUP_FLOW.MAX_PASSWORD_BYTES} UTF-8 bytes.`,
  KEEP: 'Write it down somewhere safe.',
  VERIFY: 'The recovery password for this file.',
  CONFIRM: '',
  MISMATCH: 'Passwords do not match.',
  MATCH: 'Passwords match.',
} as const;
export const BACKUP_COPY = {
  [BACKUP_RESULT.CANCELLED]:
    'Cancelled. Your wallet is unchanged; a partial file may remain.',
  [BACKUP_RESULT.BUSY]: 'Gyblos is already saving or opening a recovery file.',
  [BACKUP_RESULT.FAILED]: 'Could not save. Try another folder.',
  [BACKUP_RESULT.CHECK_FAILED]:
    'Saved, but it did not open. Delete that file and save again.',
} as const;
export const BACKUP_SAVE_TIP =
  'Best: a USB drive or cloud folder, so the file is safe if this computer breaks.';
export function backupPasswordFeedback(
  action: BackupAction,
  password: string,
  confirmation: string,
) {
  const creating = action === BACKUP_ACTION.CREATE;
  const valid = parseBackupRequest({ action, password }) !== null;
  const matches = password === confirmation;
  return {
    canSubmit: valid && (!creating || matches),
    passwordInvalid: password.length > 0 && !valid,
    passwordHint: !valid
      ? password.length < BACKUP_FLOW.MIN_PASSWORD_CHARACTERS
        ? FEEDBACK.MINIMUM
        : FEEDBACK.TOO_LONG
      : creating
        ? FEEDBACK.KEEP
        : FEEDBACK.VERIFY,
    confirmationInvalid: creating && confirmation.length > 0 && !matches,
    confirmationHint: !creating
      ? ''
      : !confirmation
        ? FEEDBACK.CONFIRM
        : matches
          ? FEEDBACK.MATCH
          : FEEDBACK.MISMATCH,
  };
}
