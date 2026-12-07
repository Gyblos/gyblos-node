import { PREVIEW_ONBOARDING } from './constants';

export const ONBOARDING_FLOW_REWRITES: readonly [string, string][] = [
  [
    '  const [progress, setProgress] = useState<OnboardingProgress>(\n    ONBOARDING_PROGRESS.NONE,\n  );',
    `  const [progress, setProgress] = useState<OnboardingProgress>(\n    new URLSearchParams(location.search).get('${PREVIEW_ONBOARDING.QUERY}') === '${PREVIEW_ONBOARDING.READY}'\n      ? ONBOARDING_PROGRESS.VERIFIED\n      : ONBOARDING_PROGRESS.NONE,\n  );`,
  ],
  [
    "'Cancelled. Your wallet was not changed. If writing had started, the encrypted file may remain.'",
    "'Cancelled. Your wallet is unchanged; a partial file may remain.'",
  ],
  [
    "'A backup operation is already running.'",
    "'Gyblos is already saving or opening a recovery file.'",
  ],
  [
    "'Could not complete the backup. Check the password, selected file and location. Existing files are never replaced.'",
    "'Could not save. Try another folder.'",
  ],
  [
    "'Could not verify. Check the password and choose the file you just saved.'",
    "'That file did not open with this recovery password.'",
  ],
  [
    "'Device approval was not given. Your wallet was not changed.'",
    "'Your computer did not confirm. Nothing changed.'",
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
        'Saved, but it did not open. Delete that file and save again.',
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
    "KEEP: 'Write it down somewhere safe.'",
  ],
  [
    "VERIFY: 'Enter the password used to create this backup.'",
    "VERIFY: 'The recovery password for this file.'",
  ],
  ["CONFIRM: 'Repeat your password to confirm it.'", "CONFIRM: ''"],
];

export const RESTORE_COPY_REWRITES: readonly [string, string][] = [
  [
    "'Protected wallet storage is unavailable.'",
    "'Secure storage on this computer is unavailable.'",
  ],
];
