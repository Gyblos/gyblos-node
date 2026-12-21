// Compact inline restore controls reuse Settings fields; all file/key work stays in the host.
import { useEffect, useState } from 'react';

import {
  WALLET_SETTINGS_ACTION,
  WALLET_SETTINGS_RESULT,
} from '../wallet/settings-model';
import { validSetupPassword } from '../wallet/setup-model';
import { BUTTON_VARIANT } from './constants';
import { ValueField } from './Form';
import { Notice } from './Notice';
import { TONE } from './status-tone';
import { Button, Note } from './UI';
import { PasswordField } from './WalletBackup';
import { useDesktopWalletActions } from './WalletState';

export const restoreCopy = {
  [WALLET_SETTINGS_RESULT.RESTORED]:
    'Wallet added. Choose Use wallet to switch to it.',
  [WALLET_SETTINGS_RESULT.EXISTS]: 'This wallet is already on this device.',
  [WALLET_SETTINGS_RESULT.CANCELLED]:
    'Cancelled. Your active wallet was not changed.',
  [WALLET_SETTINGS_RESULT.BUSY]: 'Another wallet operation is running.',
  [WALLET_SETTINGS_RESULT.FAILED]:
    'Couldn’t open this file. Check the file and its recovery password.',
  [WALLET_SETTINGS_RESULT.UNAVAILABLE]:
    'Secure storage on this computer is unavailable.',
  [WALLET_SETTINGS_RESULT.RECOVERY_REQUIRED]:
    'Existing data was preserved. Wallet storage needs attention.',
  [WALLET_SETTINGS_RESULT.SELECTED]: 'Wallet selected.',
};

function useFileChoice(busy: boolean) {
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState('');
  const [submitted, setSubmitted] = useState(false);
  useEffect(
    () => () => {
      void window.desktopWallet?.discardRecovery().catch(() => {});
    },
    [],
  );
  const waiting = busy || choosing;
  async function choose() {
    setPassword('');
    setSubmitted(false);
    setError('');
    setChoosing(true);
    setName('');
    const selected = await window.desktopWallet
      ?.chooseRecovery()
      .catch(() => false);
    if (typeof selected === 'string') setName(selected);
    else if (selected !== null)
      setError('Couldn’t read the recovery file. Choose it again.');
    setChoosing(false);
  }

  function back() {
    setName('');
    setSubmitted(false);
    setPassword('');
    void window.desktopWallet?.discardRecovery().catch(() => {});
  }
  return {
    password,
    setPassword,
    name,
    waiting,
    error,
    submitted,
    setSubmitted,
    choose,
    back,
  };
}

function RecoveryActions({
  name,
  done,
  waiting,
  password,
  onboarding,
  choose,
  back,
  close,
}: {
  name: string;
  done: boolean;
  waiting: boolean;
  password: string;
  onboarding: boolean;
  choose(): Promise<void>;
  back(): void;
  close(): void;
}) {
  return (
    <div className="wallet-onboarding-actions">
      {!done &&
        (name ? (
          <Button
            variant={BUTTON_VARIANT.PRIMARY}
            type="submit"
            disabled={waiting || !validSetupPassword(password)}
          >
            {waiting ? 'Restoring…' : 'Restore wallet'}
          </Button>
        ) : (
          <Button
            variant={BUTTON_VARIANT.PRIMARY}
            disabled={waiting}
            onClick={() => void choose()}
          >
            Choose recovery file…
          </Button>
        ))}
      <Button
        disabled={waiting}
        onClick={() => {
          if (!name || !onboarding) return close();
          back();
        }}
      >
        {onboarding ? 'Back' : 'Done'}
      </Button>
    </div>
  );
}

export function RecoveryForm({
  busy,
  message,
  close,
  restore,
  onboarding = false,
}: {
  busy: boolean;
  message: string;
  close(): void;
  restore(password: string): Promise<void>;
  onboarding?: boolean;
}) {
  const {
    password,
    setPassword,
    name,
    waiting,
    error,
    submitted,
    setSubmitted,
    choose,
    back,
  } = useFileChoice(busy);
  const notice = error || (submitted && message);
  const done =
    !onboarding && notice === restoreCopy[WALLET_SETTINGS_RESULT.RESTORED];
  return (
    <form
      className={onboarding ? 'wallet-onboarding-form' : 'wallet-details'}
      aria-label="Restore wallet"
      onSubmit={(event) => {
        event.preventDefault();
        if (!name || waiting || !validSetupPassword(password)) return;
        setPassword('');
        setSubmitted(true);
        void restore(password);
      }}
    >
      {!name && onboarding && (
        <Note>
          Choose the recovery file you saved in Gyblos. It stays on this
          computer.
        </Note>
      )}
      {name && !done && (
        <>
          <Note>Enter the password you chose when you saved this file.</Note>
          <ValueField label="Recovery file" value={name}>
            <Button disabled={waiting} onClick={() => void choose()}>
              Change file
            </Button>
          </ValueField>
          <PasswordField
            label="Recovery password"
            value={password}
            change={setPassword}
            busy={waiting}
            creating={false}
            autoFocus
          />
        </>
      )}
      {notice && (
        <Notice tone={done ? TONE.SUCCESS : TONE.WARNING}>{notice}</Notice>
      )}
      <RecoveryActions
        name={name}
        done={done}
        waiting={waiting}
        password={password}
        onboarding={onboarding}
        choose={choose}
        back={back}
        close={close}
      />
    </form>
  );
}
export function WalletRestore({ close }: { close: () => void }) {
  const [message, setMessage] = useState('');
  const { busy, manage } = useDesktopWalletActions();
  async function restore(password: string) {
    setMessage('');
    setMessage(
      restoreCopy[
        await manage({ action: WALLET_SETTINGS_ACTION.RESTORE, password })
      ],
    );
  }
  return (
    <>
      <Note>
        Your current wallet stays available. Restore adds another wallet.
      </Note>
      <RecoveryForm
        busy={busy}
        close={close}
        restore={restore}
        message={message}
      />
    </>
  );
}
