// Compact backup controls reuse wallet/dialog styles; only passwords and status cross IPC.
// A successful saved-file check persists identity-bound metadata, never a funding capability.
import { useCallback, useEffect, useId, useState } from 'react';

import {
  BACKUP_ACTION,
  BACKUP_FLOW,
  BACKUP_LOCATION_ACTION,
  BACKUP_RESULT,
  type BackupAction,
  type BackupLocation,
  type BackupLocationAction,
} from '../wallet/backup-flow-model';
import {
  BACKUP_COPY,
  BACKUP_SAVE_TIP,
  backupPasswordFeedback,
} from './backup-feedback';
import { BUTTON_VARIANT } from './constants';
import { FormField, FormInput, ValueField } from './Form';
import { Button, Note } from './UI';
import { useDesktopWallet, useDesktopWalletActions } from './WalletState';

function useWalletBackup() {
  const wallet = useDesktopWallet();
  const [address] = useState(wallet.address);
  const actions = useDesktopWalletActions();
  const [action, setAction] = useState<BackupAction>(BACKUP_ACTION.CREATE);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const creating = action === BACKUP_ACTION.CREATE;
  async function submit() {
    if (
      busy ||
      actions.busy ||
      !backupPasswordFeedback(action, password, confirmation).canSubmit
    )
      return;
    setBusy(true);
    setMessage('');
    const request = { action, password, address };
    setPassword('');
    setConfirmation('');
    try {
      const result = address
        ? await actions.backup({ ...request, address })
        : BACKUP_RESULT.FAILED;
      if (result === BACKUP_RESULT.VERIFIED)
        setMessage(
          creating
            ? 'Recovery file saved and checked.'
            : 'Recovery file checked for this wallet.',
        );
      else if (!creating && result === BACKUP_RESULT.FAILED)
        setMessage('That file did not open with this recovery password.');
      else setMessage(BACKUP_COPY[result]);
    } catch {
      setMessage('Recovery files are unavailable. Your wallet is unchanged.');
    } finally {
      setBusy(false);
    }
  }
  function choose(next: BackupAction) {
    setAction(next);
    setPassword('');
    setConfirmation('');
    setMessage('');
  }
  return {
    feedback: backupPasswordFeedback(action, password, confirmation),
    creating,
    password,
    setPassword,
    confirmation,
    setConfirmation,
    busy: busy || actions.busy,
    message,
    submit,
    choose,
  };
}
export function useRecoveryFile() {
  const [location, setLocation] = useState<BackupLocation | null>(null);
  const run = useCallback(async (action: BackupLocationAction) => {
    const next = await window.desktopWallet
      ?.backupLocation(action)
      .catch(() => null);
    if (next) setLocation(next);
  }, []);
  useEffect(() => {
    void run(BACKUP_LOCATION_ACTION.READ);
  }, [run]);
  const refresh = useCallback(
    () => void run(BACKUP_LOCATION_ACTION.READ),
    [run],
  );
  return {
    location,
    change: () => void run(BACKUP_LOCATION_ACTION.CHANGE),
    refresh,
  };
}
export function SaveToField({
  folder,
  busy,
  change,
}: {
  folder: string;
  busy: boolean;
  change(): void;
}) {
  return (
    <ValueField label="Save to" value={folder} tip={BACKUP_SAVE_TIP}>
      <Button disabled={busy} onClick={change}>
        Change…
      </Button>
    </ValueField>
  );
}
export function PasswordField({
  label,
  value,
  change,
  busy,
  creating,
  autoFocus = false,
  hint,
  invalid = false,
}: {
  label: string;
  value: string;
  change(value: string): void;
  busy: boolean;
  creating: boolean;
  autoFocus?: boolean;
  hint?: string;
  invalid?: boolean;
}) {
  const hintId = useId();
  return (
    <FormField label={label}>
      <FormInput
        type="password"
        autoFocus={autoFocus}
        autoComplete={creating ? 'new-password' : 'off'}
        value={value}
        disabled={busy}
        maxLength={BACKUP_FLOW.MAX_PASSWORD_BYTES}
        aria-invalid={invalid || undefined}
        aria-describedby={hint ? hintId : undefined}
        onChange={(event) => change(event.target.value)}
      />
      {hint && (
        <small
          id={hintId}
          className="modal-note"
          role={invalid ? 'alert' : undefined}
        >
          {hint}
        </small>
      )}
    </FormField>
  );
}
function RecoveryFileChoice({
  creating,
  busy,
  choose,
}: {
  creating: boolean;
  busy: boolean;
  choose(action: BackupAction): void;
}) {
  return (
    <div
      className="connection-location"
      role="group"
      aria-label="Recovery file action"
    >
      <Button
        variant={creating ? BUTTON_VARIANT.TONAL : BUTTON_VARIANT.GHOST}
        disabled={busy}
        aria-pressed={creating}
        onClick={() => choose(BACKUP_ACTION.CREATE)}
      >
        Save recovery file
      </Button>
      <Button
        variant={!creating ? BUTTON_VARIANT.TONAL : BUTTON_VARIANT.GHOST}
        disabled={busy}
        aria-pressed={!creating}
        onClick={() => choose(BACKUP_ACTION.VERIFY)}
      >
        Check a saved file
      </Button>
    </div>
  );
}
export function WalletBackup() {
  const {
    feedback,
    creating,
    password,
    setPassword,
    confirmation,
    setConfirmation,
    busy,
    message,
    submit,
    choose,
  } = useWalletBackup();
  const recovery = useRecoveryFile();
  return (
    <section className="wallet-details" aria-label="Recovery file">
      <Note>
        {creating
          ? 'It restores your wallet in Gyblos if this computer is lost or breaks.'
          : 'Open a recovery file you saved before to check it.'}
      </Note>
      <RecoveryFileChoice creating={creating} busy={busy} choose={choose} />
      {creating && (
        <SaveToField
          folder={recovery.location?.folder ?? ''}
          busy={busy}
          change={recovery.change}
        />
      )}
      <PasswordField
        label="Recovery password"
        value={password}
        change={setPassword}
        busy={busy}
        creating={creating}
        hint={feedback.passwordHint}
        invalid={feedback.passwordInvalid}
      />
      {creating && (
        <PasswordField
          label="Type it again"
          value={confirmation}
          change={setConfirmation}
          busy={busy}
          creating={creating}
          hint={feedback.confirmationHint}
          invalid={feedback.confirmationInvalid}
        />
      )}
      <Button
        variant={BUTTON_VARIANT.PRIMARY}
        disabled={busy || !feedback.canSubmit}
        onClick={() => void submit()}
      >
        {busy
          ? 'Working…'
          : creating
            ? 'Save recovery file…'
            : 'Open recovery file…'}
      </Button>
      <p className="modal-note" role="status" aria-live="polite">
        {message}
      </p>
    </section>
  );
}
