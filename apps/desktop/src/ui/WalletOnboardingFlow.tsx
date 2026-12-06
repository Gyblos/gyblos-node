import { useState } from 'react';

import {
  BACKUP_ACTION,
  BACKUP_RESULT,
  type BackupAction,
} from '../wallet/backup-flow-model';
import { WALLET_STATUS } from '../wallet/model';
import {
  parseWalletCollection,
  WALLET_SETTINGS_ACTION,
  WALLET_SETTINGS_RESULT,
} from '../wallet/settings-model';
import {
  ONBOARDING_PROGRESS,
  onboardingStage,
  type OnboardingProgress,
} from './onboarding-state';
import { restoreCopy } from './WalletRestore';
import { useDesktopWallet, useDesktopWalletActions } from './WalletState';

const BACKUP_COPY = {
  [BACKUP_RESULT.CANCELLED]:
    'Cancelled. Your wallet was not changed. If writing had started, the encrypted file may remain.',
  [BACKUP_RESULT.BUSY]: 'A backup operation is already running.',
  [BACKUP_RESULT.FAILED]:
    'Could not complete the backup. Check the password, selected file and location. Existing files are never replaced.',
};
const VERIFY_FAILED =
  'Could not verify. Check the password and choose the file you just saved.';
const NOT_APPROVED =
  'Device approval was not given. Your wallet was not changed.';
async function walletAddresses() {
  const collection = await window.desktopWallet?.collection().catch(() => null);
  return collection
    ? parseWalletCollection(collection).wallets.map((item) => item.address)
    : null;
}
async function restoreAndSelect(
  actions: ReturnType<typeof useDesktopWalletActions>,
  password: string,
) {
  const before = await walletAddresses();
  if (!before) return WALLET_SETTINGS_RESULT.FAILED;
  const result = await actions.manage({
    action: WALLET_SETTINGS_ACTION.RESTORE,
    password,
  });
  if (result !== WALLET_SETTINGS_RESULT.RESTORED) return result;
  const added = (await walletAddresses())?.find(
    (address) => !before.includes(address),
  );
  return added
    ? actions.manage({ action: WALLET_SETTINGS_ACTION.SELECT, address: added })
    : WALLET_SETTINGS_RESULT.FAILED;
}

export function useOnboarding() {
  const wallet = useDesktopWallet();
  const actions = useDesktopWalletActions();
  const [progress, setProgress] = useState<OnboardingProgress>(
    ONBOARDING_PROGRESS.NONE,
  );
  const [error, setError] = useState('');
  const stage = onboardingStage(wallet, null, progress);
  function go(next: OnboardingProgress) {
    setError('');
    setProgress(next);
  }
  async function setup() {
    setError('');
    const result = await actions.activate();
    if (result.wallet.status === WALLET_STATUS.LOCKED) setError(NOT_APPROVED);
  }
  async function backup(action: BackupAction, password: string) {
    setError('');
    if (!wallet.address) return;
    const result = await actions.backup({
      action,
      password,
      address: wallet.address,
    });
    if (result === BACKUP_RESULT.SAVED) setProgress(ONBOARDING_PROGRESS.SAVED);
    else if (result === BACKUP_RESULT.VERIFIED)
      setProgress(ONBOARDING_PROGRESS.VERIFIED);
    else
      setError(
        action === BACKUP_ACTION.VERIFY && result === BACKUP_RESULT.FAILED
          ? VERIFY_FAILED
          : BACKUP_COPY[result],
      );
  }
  async function restore(password: string) {
    setError('');
    const current =
      wallet.status === WALLET_STATUS.READY
        ? null
        : (await actions.activate()).wallet;
    if (current && current.status !== WALLET_STATUS.READY) {
      setError(NOT_APPROVED);
      return;
    }
    const result = await restoreAndSelect(actions, password).catch(
      () => WALLET_SETTINGS_RESULT.FAILED,
    );
    if (result === WALLET_SETTINGS_RESULT.SELECTED)
      setProgress(ONBOARDING_PROGRESS.RESTORED);
    else setError(restoreCopy[result]);
  }
  return {
    wallet,
    stage,
    error,
    busy: actions.busy,
    go,
    setup,
    backup,
    restore,
    retry: () => void actions.activate(),
  };
}
export type Onboarding = ReturnType<typeof useOnboarding>;
