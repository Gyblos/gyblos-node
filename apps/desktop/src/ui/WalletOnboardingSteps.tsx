import { Archive, Check, Key, ShieldCheck } from '@phosphor-icons/react';
import { useId, useState, type ReactNode } from 'react';

import { BACKUP_ACTION } from '../wallet/backup-flow-model';
import { backupPasswordFeedback } from './backup-feedback';
import { BUTTON_VARIANT } from './constants';
import { CopyField } from './Form';
import { Notice } from './Notice';
import {
  ONBOARDING_PROGRESS,
  ONBOARDING_STAGE,
  type OnboardingStage,
} from './onboarding-state';
import { TONE } from './status-tone';
import { Button } from './UI';
import { PasswordField } from './WalletBackup';
import type { Onboarding } from './WalletOnboardingFlow';

const STEP_ORDER: readonly OnboardingStage[] = [
  ONBOARDING_STAGE.SETUP,
  ONBOARDING_STAGE.BACKUP,
  ONBOARDING_STAGE.VERIFY,
  ONBOARDING_STAGE.DONE,
];

function stepDone(stage: OnboardingStage, step: OnboardingStage) {
  const current = STEP_ORDER.indexOf(
    stage === ONBOARDING_STAGE.LOADING ? ONBOARDING_STAGE.SETUP : stage,
  );
  return current > STEP_ORDER.indexOf(step);
}
function Marker({ done, icon }: { done: boolean; icon: ReactNode }) {
  return (
    <span aria-hidden="true">
      {done ? <Check size={13} weight="bold" /> : icon}
    </span>
  );
}

export function SetupStep({ flow }: { flow: Onboarding }) {
  const active =
    flow.stage === ONBOARDING_STAGE.SETUP ||
    flow.stage === ONBOARDING_STAGE.LOADING;
  const done = stepDone(flow.stage, ONBOARDING_STAGE.SETUP);
  const waiting = flow.busy || flow.stage === ONBOARDING_STAGE.LOADING;
  return (
    <li data-done={done} aria-current={active ? 'step' : undefined}>
      <Marker done={done} icon={<ShieldCheck size={14} />} />
      <div>
        <strong>Create or unlock your wallet</strong>
        <small>
          {done
            ? 'Protected by this device.'
            : 'It holds the USDC you pay sellers with. It stays on this computer, protected by your device.'}
        </small>
        {active && (
          <div className="wallet-onboarding-actions">
            <Button
              variant={BUTTON_VARIANT.PRIMARY}
              disabled={waiting}
              onClick={() => void flow.setup()}
            >
              {waiting
                ? 'Waiting for device approval…'
                : 'Set up or unlock wallet'}
            </Button>
            <Button
              disabled={waiting}
              onClick={() => flow.go(ONBOARDING_PROGRESS.RESTORE)}
            >
              Restore a backup
            </Button>
          </div>
        )}
        {active && flow.error && (
          <Notice tone={TONE.WARNING}>{flow.error}</Notice>
        )}
      </div>
    </li>
  );
}

function BackupPoints() {
  return (
    <>
      <div
        className="wallet-onboarding-points"
        role="group"
        aria-label="About the backup password"
      >
        <p>
          The password encrypts only this backup file. You don’t need it to use
          Gyblos every day.
        </p>
        <p>
          The file and its password restore this wallet, and its funds, on
          another computer.
        </p>
        <p>
          Keep the file somewhere other than this computer, such as a USB drive
          or cloud storage.
        </p>
      </div>
      <Notice tone={TONE.WARNING}>
        If you forget the password, no one can open the file, Gyblos included.
      </Notice>
    </>
  );
}

export function BackupStep({ flow }: { flow: Onboarding }) {
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const active = flow.stage === ONBOARDING_STAGE.BACKUP;
  const done = stepDone(flow.stage, ONBOARDING_STAGE.BACKUP);
  const feedback = backupPasswordFeedback(
    BACKUP_ACTION.CREATE,
    password,
    confirmation,
  );
  return (
    <li data-done={done} aria-current={active ? 'step' : undefined}>
      <Marker done={done} icon={<Archive size={14} />} />
      <div>
        <strong>Save an encrypted backup</strong>
        <small>
          {done
            ? 'Encrypted file saved.'
            : 'If this computer is lost, broken or reset, this file is the only way to get the wallet and its funds back.'}
        </small>
        {active && (
          <form
            className="wallet-onboarding-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (flow.busy || !feedback.canSubmit) return;
              const value = password;
              setPassword('');
              setConfirmation('');
              void flow.backup(BACKUP_ACTION.CREATE, value);
            }}
          >
            <PasswordField
              label="Backup password"
              value={password}
              change={setPassword}
              busy={flow.busy}
              creating
              autoFocus
              hint={feedback.passwordHint}
              invalid={feedback.passwordInvalid}
            />
            <PasswordField
              label="Confirm password"
              value={confirmation}
              change={setConfirmation}
              busy={flow.busy}
              creating
              hint={feedback.confirmationHint}
              invalid={feedback.confirmationInvalid}
            />
            <BackupPoints />
            {flow.error && <Notice tone={TONE.DANGER}>{flow.error}</Notice>}
            <div className="wallet-onboarding-actions">
              <Button
                type="submit"
                variant={BUTTON_VARIANT.PRIMARY}
                disabled={flow.busy || !feedback.canSubmit}
              >
                {flow.busy ? 'Saving…' : 'Save encrypted file…'}
              </Button>
              <Button
                disabled={flow.busy}
                onClick={() => flow.go(ONBOARDING_PROGRESS.SAVED)}
              >
                Verify a saved file
              </Button>
            </div>
          </form>
        )}
      </div>
    </li>
  );
}

export function VerifyStep({ flow }: { flow: Onboarding }) {
  const [password, setPassword] = useState('');
  const active = flow.stage === ONBOARDING_STAGE.VERIFY;
  const done = stepDone(flow.stage, ONBOARDING_STAGE.VERIFY);
  const feedback = backupPasswordFeedback(BACKUP_ACTION.VERIFY, password, '');
  return (
    <li data-done={done} aria-current={active ? 'step' : undefined}>
      <Marker done={done} icon={<Key size={14} />} />
      <div>
        <strong>Verify the backup</strong>
        <small>
          {done
            ? 'Backup verified for this wallet.'
            : 'Open the saved file to prove it restores this wallet.'}
        </small>
        {active && (
          <form
            className="wallet-onboarding-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (flow.busy || !feedback.canSubmit) return;
              const value = password;
              setPassword('');
              void flow.backup(BACKUP_ACTION.VERIFY, value);
            }}
          >
            <PasswordField
              label="Backup password"
              value={password}
              change={setPassword}
              busy={flow.busy}
              creating={false}
              autoFocus
              hint={feedback.passwordHint}
              invalid={feedback.passwordInvalid}
            />
            {flow.error && <Notice tone={TONE.DANGER}>{flow.error}</Notice>}
            <div className="wallet-onboarding-actions">
              <Button
                type="submit"
                variant={BUTTON_VARIANT.PRIMARY}
                disabled={flow.busy || !feedback.canSubmit}
              >
                {flow.busy ? 'Verifying…' : 'Choose file and verify…'}
              </Button>
              <Button
                disabled={flow.busy}
                onClick={() => flow.go(ONBOARDING_PROGRESS.NONE)}
              >
                Save a new file
              </Button>
            </div>
          </form>
        )}
      </div>
    </li>
  );
}

export function Restore({ flow }: { flow: Onboarding }) {
  const [password, setPassword] = useState('');
  const feedback = backupPasswordFeedback(BACKUP_ACTION.VERIFY, password, '');
  return (
    <form
      className="wallet-onboarding-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (flow.busy || !feedback.canSubmit) return;
        const value = password;
        setPassword('');
        void flow.restore(value);
      }}
    >
      <PasswordField
        label="Backup password"
        value={password}
        change={setPassword}
        busy={flow.busy}
        creating={false}
        autoFocus
        hint={feedback.passwordHint}
        invalid={feedback.passwordInvalid}
      />
      {flow.error && <Notice tone={TONE.DANGER}>{flow.error}</Notice>}
      <div className="wallet-onboarding-actions">
        <Button
          type="submit"
          variant={BUTTON_VARIANT.PRIMARY}
          disabled={flow.busy || !feedback.canSubmit}
        >
          {flow.busy ? 'Restoring…' : 'Choose file and restore…'}
        </Button>
        <Button
          disabled={flow.busy}
          onClick={() => flow.go(ONBOARDING_PROGRESS.NONE)}
        >
          Back
        </Button>
      </div>
    </form>
  );
}

export function AddressField({
  address,
  copyable,
}: {
  address: string;
  copyable: boolean;
}) {
  const id = useId();
  const [notice, setNotice] = useState('');
  return (
    <>
      <CopyField
        id={id}
        label="Wallet address"
        value={address}
        actionLabel="Copy wallet address"
        disabled={!copyable}
        onCopy={() => {
          void window.desktopWallet
            ?.copyAddress(address)
            .catch(() => false)
            .then((copied) =>
              setNotice(copied ? 'Address copied.' : 'Could not copy.'),
            );
        }}
      />
      <span className="sr-only" role="status">
        {notice}
      </span>
    </>
  );
}
