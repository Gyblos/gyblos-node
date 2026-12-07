import { Archive, Check, ShieldCheck } from '@phosphor-icons/react';
import { useId, useState, type ReactNode } from 'react';

import { BACKUP_ACTION } from '../wallet/backup-flow-model';
import { backupPasswordFeedback } from './backup-feedback';
import { BUTTON_VARIANT } from './constants';
import { CopyField, InfoTip } from './Form';
import { Notice } from './Notice';
import {
  ONBOARDING_PROGRESS,
  ONBOARDING_STAGE,
  type OnboardingStage,
} from './onboarding-state';
import { TONE } from './status-tone';
import { Button } from './UI';
import { PasswordField, SaveToField } from './WalletBackup';
import type { Onboarding } from './WalletOnboardingFlow';

const STEP_ORDER: readonly OnboardingStage[] = [
  ONBOARDING_STAGE.SETUP,
  ONBOARDING_STAGE.BACKUP,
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

const SETUP_TIP =
  'The wallet holds the USDC you pay sellers with. macOS Keychain, your Windows account, or GNOME Keyring or KWallet on Linux encrypts its key, so Gyblos can pay without asking for a password each time. Your computer may ask you to confirm.';
const SAVE_TIP =
  'Gyblos opens the file once after saving to check it. If this computer is lost or breaks, open it in Gyblos to get your wallet back. The recovery password only opens this file. Gyblos cannot reset it.';

function Title({ text, tip }: { text: string; tip: string }) {
  return (
    <strong className="preview-label-tip">
      {text}
      <InfoTip label={text} tip={tip} />
    </strong>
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
        <Title text="Set up your wallet" tip={SETUP_TIP} />
        {active && (
          <div className="wallet-onboarding-actions">
            <Button
              variant={BUTTON_VARIANT.PRIMARY}
              disabled={waiting}
              onClick={() => void flow.setup()}
            >
              {waiting ? 'Waiting for your computer…' : 'Set up wallet'}
            </Button>
            <Button
              disabled={waiting}
              onClick={() => flow.go(ONBOARDING_PROGRESS.RESTORE)}
            >
              I have a recovery file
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

export function BackupStep({
  flow,
  folder,
  changeFolder,
}: {
  flow: Onboarding;
  folder: string;
  changeFolder(): void;
}) {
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
        <Title text="Save your recovery file" tip={SAVE_TIP} />
        {active && (
          <form
            className="wallet-onboarding-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (flow.busy || !feedback.canSubmit) return;
              const value = password;
              setPassword('');
              setConfirmation('');
              void flow.backup(value);
            }}
          >
            <SaveToField
              folder={folder}
              busy={flow.busy}
              change={changeFolder}
            />
            <PasswordField
              label="Recovery password"
              value={password}
              change={setPassword}
              busy={flow.busy}
              creating
              autoFocus
              hint={feedback.passwordHint}
              invalid={feedback.passwordInvalid}
            />
            <PasswordField
              label="Type it again"
              value={confirmation}
              change={setConfirmation}
              busy={flow.busy}
              creating
              hint={feedback.confirmationHint}
              invalid={feedback.confirmationInvalid}
            />
            <Notice tone={TONE.WARNING}>
              Forget the recovery password and no one can open the file.
            </Notice>
            {flow.error && <Notice tone={TONE.DANGER}>{flow.error}</Notice>}
            <div className="wallet-onboarding-actions">
              <Button
                type="submit"
                variant={BUTTON_VARIANT.PRIMARY}
                disabled={flow.busy || !feedback.canSubmit}
              >
                {flow.busy ? 'Saving and checking…' : 'Save recovery file…'}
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
        label="Recovery password"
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
          {flow.busy ? 'Restoring…' : 'Open recovery file and restore…'}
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

export function AddressField({ address }: { address: string }) {
  const id = useId();
  const [notice, setNotice] = useState('');
  return (
    <>
      <CopyField
        id={id}
        label="Wallet address"
        value={address}
        actionLabel="Copy wallet address"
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
