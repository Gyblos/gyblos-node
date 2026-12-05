import { useEffect, useState, type CSSProperties } from 'react';

import { WALLET_STATUS } from '../wallet/model';
import { BUTTON_VARIANT } from './constants';
import { FormActions } from './Form';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Notice } from './Notice';
import {
  ONBOARDING_MARKER,
  ONBOARDING_STAGE,
  type OnboardingMarker,
  type OnboardingStage,
} from './onboarding-state';
import { SignalMark } from './Signal';
import { TONE } from './status-tone';
import { Tag } from './Tag';
import { Button } from './UI';
import { useOnboarding, type Onboarding } from './WalletOnboardingFlow';
import {
  AddressField,
  BackupStep,
  Restore,
  SetupStep,
  VerifyStep,
} from './WalletOnboardingSteps';

const COPY: Record<OnboardingStage, { title: string; detail: string }> = {
  [ONBOARDING_STAGE.SETUP]: {
    title: 'Set up your wallet',
    detail:
      'Gyblos pays sellers from a wallet on this computer. A backup lets you get it back if this computer is lost.',
  },
  [ONBOARDING_STAGE.LOADING]: {
    title: 'Set up your wallet',
    detail: 'Preparing the protected wallet on this computer…',
  },
  [ONBOARDING_STAGE.BACKUP]: {
    title: 'Back up your wallet',
    detail: 'Gyblos opens once this wallet has a saved and verified backup.',
  },
  [ONBOARDING_STAGE.VERIFY]: {
    title: 'Verify your backup',
    detail: 'Gyblos opens once this wallet has a saved and verified backup.',
  },
  [ONBOARDING_STAGE.DONE]: {
    title: 'Your wallet is ready',
    detail:
      'The backup is saved and verified. Keep the file and its password safe.',
  },
  [ONBOARDING_STAGE.RESTORE]: {
    title: 'Restore your wallet',
    detail: 'Choose your encrypted backup file and enter its password.',
  },
  [ONBOARDING_STAGE.RESTORED]: {
    title: 'Wallet restored',
    detail: 'This is the address recovered from your encrypted backup.',
  },
  [ONBOARDING_STAGE.UNAVAILABLE]: {
    title: 'Wallet storage unavailable',
    detail: 'Gyblos needs your device’s secure storage to keep the wallet.',
  },
  [ONBOARDING_STAGE.OPEN]: { title: '', detail: '' },
};

function Body({ flow, onDone }: { flow: Onboarding; onDone(): void }) {
  if (flow.stage === ONBOARDING_STAGE.RESTORE) return <Restore flow={flow} />;
  if (flow.stage === ONBOARDING_STAGE.UNAVAILABLE)
    return (
      <div className="wallet-onboarding-form">
        <Notice tone={TONE.DANGER}>
          {flow.wallet.status === WALLET_STATUS.RECOVERY_REQUIRED
            ? 'Wallet needs recovery. Existing data was preserved; no replacement was created.'
            : 'On Linux, enable GNOME Keyring or KWallet, then try again. No wallet was created.'}
        </Notice>
        <div className="wallet-onboarding-actions">
          <Button
            variant={BUTTON_VARIANT.PRIMARY}
            disabled={flow.busy}
            onClick={flow.retry}
          >
            {flow.busy ? 'Checking…' : 'Try again'}
          </Button>
        </div>
      </div>
    );
  const finished =
    flow.stage === ONBOARDING_STAGE.DONE ||
    flow.stage === ONBOARDING_STAGE.RESTORED;
  return (
    <>
      {flow.stage !== ONBOARDING_STAGE.RESTORED && (
        <ol className="preview-steps" aria-label="Wallet setup steps">
          <SetupStep flow={flow} />
          <BackupStep flow={flow} />
          <VerifyStep flow={flow} />
        </ol>
      )}
      {finished && flow.wallet.address && (
        <AddressField
          address={flow.wallet.address}
          copyable={flow.wallet.backupVerified}
        />
      )}
      {finished && (
        <div className="wallet-onboarding-actions">
          <Button variant={BUTTON_VARIANT.PRIMARY} autoFocus onClick={onDone}>
            Open Gyblos
          </Button>
        </div>
      )}
    </>
  );
}

function StatusTag({ stage }: { stage: OnboardingStage }) {
  if (stage === ONBOARDING_STAGE.DONE)
    return (
      <Tag tone={TONE.SUCCESS} dot>
        Backup verified
      </Tag>
    );
  if (stage === ONBOARDING_STAGE.RESTORED)
    return (
      <Tag tone={TONE.SUCCESS} dot>
        Restored
      </Tag>
    );
  if (stage === ONBOARDING_STAGE.UNAVAILABLE)
    return <Tag tone={TONE.DANGER}>Unavailable</Tag>;
  if (stage === ONBOARDING_STAGE.VERIFY)
    return <Tag tone={TONE.WARNING}>Not verified</Tag>;
  if (stage === ONBOARDING_STAGE.BACKUP)
    return <Tag tone={TONE.WARNING}>Backup needed</Tag>;
  return null;
}

export function SkipBackupConfirmation({
  close,
  skip,
}: {
  close(): void;
  skip(): void;
}) {
  return (
    <Modal title="Skip the backup?" size="sm" close={close}>
      <div className="wallet-onboarding-form">
        <Notice tone={TONE.DANGER}>
          Without a verified backup, if this computer is lost, broken or reset,
          the wallet and any funds in it are gone. No one can recover them,
          Gyblos included.
        </Notice>
        <p className="wallet-onboarding-modal-copy">
          Adding funds and paid sellers stay locked until the backup is
          verified. You can back up later from Usage &amp; payments.
        </p>
        <FormActions>
          <Button className="wallet-onboarding-destructive" onClick={skip}>
            Skip anyway
          </Button>
          <Button variant={BUTTON_VARIANT.PRIMARY} autoFocus onClick={close}>
            Back up now
          </Button>
        </FormActions>
      </div>
    </Modal>
  );
}

export function BackupReminder({ onBackup }: { onBackup(): void }) {
  return (
    <div className="wallet-onboarding-reminder">
      <Notice tone={TONE.WARNING}>
        This wallet has no verified backup. Adding funds and paid sellers stay
        locked until you back it up.
      </Notice>
      <Button variant={BUTTON_VARIANT.PRIMARY} onClick={onBackup}>
        Back up now
      </Button>
    </div>
  );
}

export function BackupRequired({
  close,
  onBackup,
}: {
  close(): void;
  onBackup(): void;
}) {
  return (
    <Modal title="Back up your wallet first" size="sm" close={close}>
      <div className="wallet-onboarding-form">
        <p className="wallet-onboarding-modal-copy">
          Paid sellers and adding funds need a verified wallet backup. It is the
          only way to recover your funds if this computer is lost.
        </p>
        <FormActions>
          <Button onClick={close}>Not now</Button>
          <Button variant={BUTTON_VARIANT.PRIMARY} autoFocus onClick={onBackup}>
            Back up now
          </Button>
        </FormActions>
      </div>
    </Modal>
  );
}

function GateFooter({
  busy,
  onCancel,
  onSkip,
}: {
  busy: boolean;
  onCancel?(): void;
  onSkip?(): void;
}) {
  const action = onCancel
    ? { label: 'Back to Gyblos', run: onCancel }
    : onSkip && { label: 'Skip for now', run: onSkip };
  return (
    <footer>
      <span>
        Chat, sellers and API keys open after this step. No payment is made
        here.
      </span>
      {action && (
        <Button disabled={busy} onClick={action.run}>
          {action.label}
        </Button>
      )}
    </footer>
  );
}

export function WalletOnboarding({
  light,
  style,
  onFinish,
  onCancel,
}: {
  light: boolean;
  style: CSSProperties;
  onFinish(marker: OnboardingMarker): void;
  onCancel?(): void;
}) {
  const flow = useOnboarding();
  useEffect(() => {
    if (flow.stage === ONBOARDING_STAGE.OPEN)
      onFinish(ONBOARDING_MARKER.VERIFIED);
  }, [flow.stage, onFinish]);
  const [skipping, setSkipping] = useState(false);
  const copy = COPY[flow.stage];
  const skippable =
    flow.stage === ONBOARDING_STAGE.BACKUP ||
    flow.stage === ONBOARDING_STAGE.VERIFY;
  const finished =
    flow.stage === ONBOARDING_STAGE.DONE ||
    flow.stage === ONBOARDING_STAGE.RESTORED;
  return (
    <div
      style={style}
      className={
        'app desktop-frame wallet-onboarding ' + (light ? 'light' : '')
      }
    >
      <div className="wallet-onboarding-drag" aria-hidden="true" />
      <main
        className="wallet-onboarding-sheet"
        aria-labelledby="wallet-onboarding-title"
      >
        <header>
          <div className="wallet-onboarding-brand">
            <SignalMark /> Gyblos
            <StatusTag stage={flow.stage} />
          </div>
          <h1 id="wallet-onboarding-title" tabIndex={-1}>
            {copy.title}
          </h1>
          <small>{copy.detail}</small>
        </header>
        <Body
          flow={flow}
          onDone={() =>
            onFinish(
              flow.stage === ONBOARDING_STAGE.RESTORED
                ? ONBOARDING_MARKER.RESTORED
                : ONBOARDING_MARKER.VERIFIED,
            )
          }
        />
        {!finished && (
          <GateFooter
            busy={flow.busy}
            onCancel={onCancel}
            onSkip={skippable ? () => setSkipping(true) : undefined}
          />
        )}
        <MotionPresence>
          {skipping && (
            <SkipBackupConfirmation
              close={() => setSkipping(false)}
              skip={() => onFinish(ONBOARDING_MARKER.SKIPPED)}
            />
          )}
        </MotionPresence>
      </main>
    </div>
  );
}
