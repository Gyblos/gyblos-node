export const ONBOARDING_FLOW_REWRITES: readonly [string, string][] = [
  [
    "'Cancelled. Your wallet was not changed. If writing had started, the encrypted file may remain.'",
    "'Cancelled. Your wallet was not changed. A partly written recovery file may remain.'",
  ],
  [
    "'A backup operation is already running.'",
    "'Gyblos is already saving or opening a recovery file.'",
  ],
  [
    "'Could not complete the backup. Check the password, selected file and location. Existing files are never replaced.'",
    "'Could not save the recovery file. Check the place you chose. Existing files are never replaced.'",
  ],
  [
    "'Could not verify. Check the password and choose the file you just saved.'",
    "'That file did not open with this recovery password. Choose the file you just saved and check the password.'",
  ],
  [
    "'Device approval was not given. Your wallet was not changed.'",
    "'Your computer did not confirm. Your wallet was not changed.'",
  ],
  [
    '  async function restore(password: string) {',
    `  async function saveAndCheck(password: string) {
    setError('');
    if (!wallet.address) return;
    const request = { password, address: wallet.address };
    const saved = await actions.backup({
      ...request,
      action: BACKUP_ACTION.CREATE,
    });
    if (saved === BACKUP_RESULT.VERIFIED) {
      setProgress(ONBOARDING_PROGRESS.VERIFIED);
      return;
    }
    if (saved !== BACKUP_RESULT.SAVED) {
      setError(BACKUP_COPY[saved]);
      return;
    }
    const checked = await actions.backup({
      ...request,
      action: BACKUP_ACTION.VERIFY,
    });
    if (checked === BACKUP_RESULT.VERIFIED)
      setProgress(ONBOARDING_PROGRESS.VERIFIED);
    else if (checked === BACKUP_RESULT.FAILED)
      setError(
        'The file was saved, but it did not open with this recovery password. Do not keep that file: save a new recovery file.',
      );
    else if (checked !== BACKUP_RESULT.SAVED) setError(BACKUP_COPY[checked]);
  }
  async function restore(password: string) {`,
  ],
  ['    backup,\n    restore,', '    backup,\n    saveAndCheck,\n    restore,'],
];

export const BACKUP_FEEDBACK_REWRITES: readonly [string, string][] = [
  [
    "KEEP: 'Keep this password to restore your backup.'",
    "KEEP: 'You need this recovery password to open the file.'",
  ],
  [
    "VERIFY: 'Enter the password used to create this backup.'",
    "VERIFY: 'Type the recovery password you chose for this file.'",
  ],
  [
    "CONFIRM: 'Repeat your password to confirm it.'",
    "CONFIRM: 'Type the recovery password again.'",
  ],
];

export const RESTORE_COPY_REWRITES: readonly [string, string][] = [
  [
    "'Protected wallet storage is unavailable.'",
    "'Secure storage on this computer is unavailable.'",
  ],
];
