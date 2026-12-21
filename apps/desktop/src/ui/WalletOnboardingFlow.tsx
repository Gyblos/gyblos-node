import { useEffect, useState } from 'react';

import { BACKUP_ACTION, BACKUP_RESULT } from '../wallet/backup-flow-model';
import { WALLET_STATUS } from '../wallet/model';
import {
  parseWalletCollection,
  WALLET_SETTINGS_ACTION,
  WALLET_SETTINGS_RESULT,
} from '../wallet/settings-model';
import { BACKUP_COPY } from './backup-feedback';
import {
  ONBOARDING_PROGRESS,
  onboardingStage,
  type OnboardingProgress,
} from './onboarding-state';
import { restoreCopy } from './WalletRestore';
import { useDesktopWallet, useDesktopWalletActions } from './WalletState';

const NOT_APPROVED =
  'Wallet still locked. Allow access in the system prompt to continue.';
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
  if (!before.length) return WALLET_SETTINGS_RESULT.SELECTED;
  const added = (await walletAddresses())?.find(
    (address) => !before.includes(address),
  );
  return added
    ? actions.manage({ action: WALLET_SETTINGS_ACTION.SELECT, address: added })
    : WALLET_SETTINGS_RESULT.FAILED;
}

function usePresence() {
  const [stored, setStored] = useState<boolean | null>();
  const [attempt, retryPresence] = useState(0);
  useEffect(() => {
    let live = true;
    void (async () => {
      const found = await window.desktopWallet?.presence().catch(() => null);
      if (live) setStored(found ?? null);
    })();
    return () => {
      live = false;
    };
  }, [attempt]);
  return { stored, setStored, retryPresence };
}

export function useOnboarding() {
  const wallet = useDesktopWallet();
  const actions = useDesktopWalletActions();
  const [progress, setProgress] = useState<OnboardingProgress>(
    ONBOARDING_PROGRESS.NONE,
  );
  const [error, setError] = useState('');
  const { stored, setStored, retryPresence } = usePresence();
  const stage = onboardingStage(wallet, null, progress);
  function go(next: OnboardingProgress) {
    setError('');
    setProgress(next);
  }
  async function setup() {
    setError('');
    if (typeof stored !== 'boolean') return;
    const result = await actions.activate(stored);
    if (result.wallet.status === WALLET_STATUS.LOCKED) setError(NOT_APPROVED);
  }
  async function backup(password: string) {
    setError('');
    if (!wallet.address) return;
    const result = await actions.backup({
      action: BACKUP_ACTION.CREATE,
      password,
      address: wallet.address,
    });
    if (result === BACKUP_RESULT.VERIFIED)
      setProgress(ONBOARDING_PROGRESS.VERIFIED);
    else setError(BACKUP_COPY[result]);
  }
  async function restore(password: string) {
    setError('');
    const current =
      wallet.status === WALLET_STATUS.READY || stored === false
        ? null
        : (await actions.activate(true)).wallet;
    if (current && current.status !== WALLET_STATUS.READY) {
      setError(
        current.status === WALLET_STATUS.LOCKED
          ? NOT_APPROVED
          : restoreCopy[WALLET_SETTINGS_RESULT.UNAVAILABLE],
      );
      return;
    }
    const result = await restoreAndSelect(actions, password).catch(
      () => WALLET_SETTINGS_RESULT.FAILED,
    );
    if (result === WALLET_SETTINGS_RESULT.SELECTED)
      setProgress(ONBOARDING_PROGRESS.RESTORED);
    else if (result === WALLET_SETTINGS_RESULT.RECOVERY_REQUIRED) {
      setStored(true);
      go(ONBOARDING_PROGRESS.NONE);
    } else setError(restoreCopy[result]);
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
    stored,
    retry: () => {
      if (stored === null) {
        setStored(undefined);
        retryPresence((value) => value + 1);
      } else void actions.activate(stored !== false);
    },
  };
}
export type Onboarding = ReturnType<typeof useOnboarding>;
