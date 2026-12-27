import { useEffect, useState, type CSSProperties } from 'react';

import { WALLET, WALLET_STATUS } from '../wallet/model';
import { BUTTON_VARIANT } from './constants';
import { FormActions, ValueField } from './Form';
import { InstallLocationPrompt } from './InstallLocationPrompt';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Notice } from './Notice';
import {
  ONBOARDING_MARKER,
  ONBOARDING_PROGRESS,
  ONBOARDING_STAGE,
  onboardingStep,
  type OnboardingMarker,
  type OnboardingStage,
} from './onboarding-state';
import { OptionalPrivateKey } from './PrivateKey';
import { SignalMark } from './Signal';
import { TONE } from './status-tone';
import { Tag } from './Tag';
import { Button } from './UI';
import { useRecoveryFile } from './WalletBackup';
import { useOnboarding, type Onboarding } from './WalletOnboardingFlow';
import { AddressField, BackupStep, SetupStep } from './WalletOnboardingSteps';
import { RecoveryForm } from './WalletRestore';

const COPY: Record<OnboardingStage, { title: string; detail: string }> = {
  [ONBOARDING_STAGE.SETUP]: {
    title: 'Set up your wallet',
    detail:
      'Its key stays on this computer, encrypted by your system keychain.',
  },
  [ONBOARDING_STAGE.LOADING]: {
    title: 'Set up your wallet',
    detail:
      'Its key stays on this computer, encrypted by your system keychain.',
  },
  [ONBOARDING_STAGE.BACKUP]: {
    title: 'Save your recovery file',
    detail:
      'It restores your wallet in Gyblos if this computer is lost or breaks.',
  },
  [ONBOARDING_STAGE.DONE]: {
    title: 'Your wallet is ready',
    detail: 'Keep a copy off this computer.',
  },
  [ONBOARDING_STAGE.RESTORE]: {
    title: 'Restore your wallet',
    detail: '',
  },
  [ONBOARDING_STAGE.RESTORED]: { title: 'Wallet restored', detail: '' },
  [ONBOARDING_STAGE.UNAVAILABLE]: {
    title: 'Wallet storage unavailable',
    detail: 'Gyblos needs this computer’s secure storage.',
  },
  [ONBOARDING_STAGE.OPEN]: { title: '', detail: '' },
};

function WalletAccess({ flow }: { flow: Onboarding }) {
  if (flow.stored === undefined) return null;
  if (flow.stored === null)
    return (
      <FormActions align="start">
        <Button variant={BUTTON_VARIANT.PRIMARY} onClick={flow.retry}>
          Try again
        </Button>
      </FormActions>
    );
  return (
    <>
      {flow.error && <Notice tone={TONE.WARNING}>{flow.error}</Notice>}
      <FormActions align="start">
        <Button
          variant={BUTTON_VARIANT.PRIMARY}
          disabled={flow.busy}
          onClick={() => void flow.setup()}
        >
          Unlock wallet
        </Button>
        <Button
          disabled={flow.busy}
          onClick={() => flow.go(ONBOARDING_PROGRESS.RESTORE)}
        >
          Restore from file…
        </Button>
      </FormActions>
    </>
  );
}

function Body({ flow, onDone }: { flow: Onboarding; onDone(): void }) {
  const recovery = useRecoveryFile();
  const { refresh } = recovery;
  const done = flow.stage === ONBOARDING_STAGE.DONE;
  useEffect(() => {
    if (done) refresh();
  }, [done, refresh]);
  if (flow.stage === ONBOARDING_STAGE.RESTORE)
    return (
      <RecoveryForm
        onboarding
        busy={flow.busy}
        message={flow.error}
        restore={flow.restore}
        close={() => flow.go(ONBOARDING_PROGRESS.NONE)}
      />
    );
  if (flow.stage === ONBOARDING_STAGE.SETUP && flow.stored !== false) {
    return <WalletAccess flow={flow} />;
  }
  if (flow.stage === ONBOARDING_STAGE.UNAVAILABLE)
    return (
      <div className="wallet-onboarding-form">
        <Notice tone={TONE.DANGER}>
          {flow.wallet.status === WALLET_STATUS.RECOVERY_REQUIRED
            ? 'Wallet needs recovery. Nothing was deleted.'
            : navigator.platform.startsWith('Mac')
              ? 'Check access to your Mac keychain, then try again.'
              : 'On Linux, turn on GNOME Keyring or KWallet, then try again.'}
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
  const finished = done || flow.stage === ONBOARDING_STAGE.RESTORED;
  return (
    <>
      {!finished && (
        <ol className="preview-steps" aria-label="Wallet setup steps">
          <SetupStep flow={flow} />
          <BackupStep
            flow={flow}
            folder={recovery.location?.folder ?? ''}
            changeFolder={recovery.change}
          />
        </ol>
      )}
      {done && recovery.location?.saved && (
        <ValueField label="Recovery file" value={recovery.location.saved} />
      )}
      {finished && flow.wallet.address && (
        <AddressField address={flow.wallet.address} />
      )}
      {done && flow.wallet.address && <OptionalPrivateKey />}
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
  const step = onboardingStep(stage);
  if (step)
    return (
      <Tag>
        Step {step.current} of {step.total}
      </Tag>
    );
  if (stage === ONBOARDING_STAGE.DONE)
    return (
      <Tag tone={TONE.SUCCESS} dot>
        Ready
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
    <Modal title="Skip the recovery file?" size="sm" close={close}>
      <div className="wallet-onboarding-form">
        <Notice tone={TONE.DANGER}>
          If this computer is lost or breaks, your wallet and its money are
          gone.
        </Notice>
        <p className="wallet-onboarding-modal-copy">
          A reminder stays in Billing.
        </p>
        <FormActions>
          <Button className="wallet-onboarding-destructive" onClick={skip}>
            Skip anyway
          </Button>
          <Button variant={BUTTON_VARIANT.PRIMARY} autoFocus onClick={close}>
            Go back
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
        No checked recovery file yet. If this computer is lost or breaks, the
        money is gone.
      </Notice>
      <Button variant={BUTTON_VARIANT.PRIMARY} onClick={onBackup}>
        Save recovery file
      </Button>
    </div>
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
        Nothing is paid here.{' '}
        <a
          className="ui-receipt-link"
          href={WALLET.GUIDE_URL}
          onClick={(event) => {
            event.preventDefault();
            void window.desktopWallet?.openGuide().catch(() => false);
          }}
        >
          Learn more
        </a>
      </span>
      {action && (
        <Button disabled={busy} onClick={action.run}>
          {action.label}
        </Button>
      )}
    </footer>
  );
}

function accessCopy(flow: Onboarding) {
  const access = flow.stage === ONBOARDING_STAGE.SETUP && flow.stored !== false;
  const mac = navigator.platform.startsWith('Mac');
  const device = mac ? 'Mac' : 'computer';
  const copy = !access
    ? COPY[flow.stage]
    : flow.stored === undefined
      ? { title: 'Checking for your wallet…', detail: '' }
      : flow.stored === null
        ? {
            title: 'Couldn’t check this ' + device,
            detail:
              'We couldn’t tell whether a wallet is already here. Your files haven’t changed.',
          }
        : {
            title: 'Unlock your wallet',
            detail:
              'We found a wallet on this ' +
              device +
              '. Unlock it to see your balance.',
          };
  return { access, mac, device, copy };
}

function AccessHeader({ flow }: { flow: Onboarding }) {
  const { access, copy } = accessCopy(flow);
  return (
    <header>
      <div className="wallet-onboarding-brand">
        <SignalMark /> Gyblos
        {!access && <StatusTag stage={flow.stage} />}
      </div>
      <h1 id="wallet-onboarding-title" tabIndex={-1}>
        {copy.title}
      </h1>
      {copy.detail && <small>{copy.detail}</small>}
    </header>
  );
}

function finishedSetup(stage: Onboarding['stage']) {
  return stage === ONBOARDING_STAGE.DONE || stage === ONBOARDING_STAGE.RESTORED;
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
  const { access, mac, device } = accessCopy(flow);
  const skippable = flow.stage === ONBOARDING_STAGE.BACKUP;
  const finished = finishedSetup(flow.stage);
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
        <AccessHeader flow={flow} />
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
        {access && flow.stored && (
          <footer>
            {mac
              ? 'If macOS asks, use your Mac password only in the system dialog.'
              : 'Allow access in your system keyring prompt.'}
          </footer>
        )}
        {flow.stage === ONBOARDING_STAGE.RESTORE && (
          <footer>
            {flow.stored
              ? 'Your existing wallet will stay on this ' + device + '.'
              : 'Your recovery file stays on this ' + device + '.'}
          </footer>
        )}
        {!finished &&
          (onCancel ||
            (!access && flow.stage !== ONBOARDING_STAGE.RESTORE)) && (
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
      <InstallLocationPrompt />
    </div>
  );
}
