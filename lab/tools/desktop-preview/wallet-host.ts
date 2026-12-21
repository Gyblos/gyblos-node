import {
  BACKUP_ACTION,
  BACKUP_FLOW,
  BACKUP_LOCATION_ACTION,
  BACKUP_RESULT,
  parseWalletSummary,
  WALLET,
  WALLET_STATUS,
} from '@gyblos/desktop/wallet';
import { WALLET_PRIVATE_KEY } from '@gyblos/desktop/wallet-constants';
import {
  WALLET_SETTINGS_ACTION,
  WALLET_SETTINGS_RESULT,
} from '@gyblos/desktop/wallet-settings-model';

import {
  PREVIEW_ONBOARDING,
  PREVIEW_PRIVATE_KEY,
  PREVIEW_WALLET_STATE,
} from './constants';

const clone = <T>(value: T) => structuredClone(value);
function action(request: unknown) {
  return request && typeof request === 'object' && 'action' in request
    ? request.action
    : null;
}

export function previewWallet(query: URLSearchParams, payer: string) {
  const onboarding = query.get(PREVIEW_ONBOARDING.QUERY);
  const locked =
    query.get(PREVIEW_WALLET_STATE.QUERY) === PREVIEW_WALLET_STATE.LOCKED;
  const initialStatus =
    locked || onboarding === PREVIEW_ONBOARDING.NEW
      ? WALLET_STATUS.LOCKED
      : onboarding === PREVIEW_ONBOARDING.UNAVAILABLE
        ? WALLET_STATUS.UNAVAILABLE
        : WALLET_STATUS.READY;
  const summary = (
    status: (typeof WALLET_STATUS)[keyof typeof WALLET_STATUS],
    address: string,
    backupVerified: boolean,
  ) =>
    parseWalletSummary({
      status,
      address: status === WALLET_STATUS.READY ? address : null,
      backupVerified: status === WALLET_STATUS.READY && backupVerified,
      fundingEnabled: false,
    });
  let wallet = summary(
    initialStatus,
    payer,
    onboarding === null && query.get('backup') !== 'needed',
  );
  let wallets = wallet.status === WALLET_STATUS.READY ? [wallet] : [];
  let failVerify =
    query.get(PREVIEW_ONBOARDING.VERIFY_QUERY) ===
    PREVIEW_ONBOARDING.VERIFY_FAIL;
  let folder: string = PREVIEW_ONBOARDING.FOLDERS[0];
  let saved: string | null = null;
  const delay = () =>
    new Promise((resolve) => setTimeout(resolve, PREVIEW_ONBOARDING.DELAY_MS));
  const collection = () => ({ wallet: clone(wallet), wallets: clone(wallets) });
  return {
    presence: async () => {
      if (query.has('slow-presence')) await delay();
      return query.get('access') === 'unknown' ? null : query.has('access');
    },
    unlock: async () => {
      if (!query.has('cancel')) {
        wallet = summary(WALLET_STATUS.READY, payer, true);
        wallets = [wallet];
      }
      return collection();
    },
    chooseRecovery: async () => 'gyblos-recovery-file.json',
    discardRecovery: async () => {},
    summary: async () => clone(wallet),
    collection: async () => collection(),
    onChanged: () => () => {},
    activate: async () => {
      await delay();
      if (wallet.status === WALLET_STATUS.LOCKED) {
        wallet = summary(WALLET_STATUS.READY, payer, false);
        wallets = [wallet];
      }
      return collection();
    },
    privateKey: async () =>
      wallet.status === WALLET_STATUS.READY
        ? {
            status: WALLET_PRIVATE_KEY.STATUS.SHOWN,
            key: PREVIEW_PRIVATE_KEY.SYNTHETIC,
          }
        : { status: WALLET_PRIVATE_KEY.STATUS.FAILED },
    copyPrivateKey: async (key: string) => {
      if (
        wallet.status !== WALLET_STATUS.READY ||
        key !== PREVIEW_PRIVATE_KEY.SYNTHETIC
      )
        return false;
      try {
        await navigator.clipboard.writeText(key);
        return true;
      } catch {
        return false;
      }
    },
    copyAddress: async () => {
      if (!wallet.address) return false;
      await navigator.clipboard.writeText(wallet.address);
      return true;
    },
    manage: async (request: unknown) => {
      if (onboarding === null) return WALLET_SETTINGS_RESULT.CANCELLED;
      await delay();
      if (action(request) === WALLET_SETTINGS_ACTION.RESTORE) {
        wallets = [
          ...wallets,
          summary(WALLET_STATUS.READY, PREVIEW_ONBOARDING.ADDRESS, false),
        ];
        return WALLET_SETTINGS_RESULT.RESTORED;
      }
      if (action(request) === WALLET_SETTINGS_ACTION.SELECT) {
        wallet = summary(
          WALLET_STATUS.READY,
          PREVIEW_ONBOARDING.ADDRESS,
          false,
        );
        return WALLET_SETTINGS_RESULT.SELECTED;
      }
      return WALLET_SETTINGS_RESULT.FAILED;
    },
    backupLocation: async (request: unknown) => {
      if (request === BACKUP_LOCATION_ACTION.CHANGE)
        folder =
          PREVIEW_ONBOARDING.FOLDERS.find((item) => item !== folder) ?? folder;
      return { folder, saved };
    },
    openGuide: async () => {
      window.open(WALLET.GUIDE_URL, '_blank', 'noreferrer');
      return true;
    },
    backup: async (request: unknown) => {
      if (onboarding === null) return BACKUP_RESULT.CANCELLED;
      await delay();
      const creating = action(request) === BACKUP_ACTION.CREATE;
      if (failVerify) {
        failVerify = false;
        return creating ? BACKUP_RESULT.CHECK_FAILED : BACKUP_RESULT.FAILED;
      }
      if (creating) saved = folder + '/' + BACKUP_FLOW.FILENAME;
      wallet = summary(WALLET_STATUS.READY, wallet.address ?? payer, true);
      wallets = wallets.map((item) =>
        item.address === wallet.address ? wallet : item,
      );
      return BACKUP_RESULT.VERIFIED;
    },
  };
}
