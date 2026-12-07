import {
  BACKUP_ACTION,
  BACKUP_RESULT,
  parseWalletSummary,
  WALLET_STATUS,
} from '@gyblos/desktop/wallet';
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
  const delay = () =>
    new Promise((resolve) => setTimeout(resolve, PREVIEW_ONBOARDING.DELAY_MS));
  const collection = () => ({ wallet: clone(wallet), wallets: clone(wallets) });
  return {
    summary: async () => clone(wallet),
    collection: async () => collection(),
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
        ? PREVIEW_PRIVATE_KEY.SYNTHETIC
        : null,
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
    backup: async (request: unknown) => {
      if (onboarding === null) return BACKUP_RESULT.CANCELLED;
      await delay();
      if (action(request) === BACKUP_ACTION.CREATE) return BACKUP_RESULT.SAVED;
      if (failVerify) {
        failVerify = false;
        return BACKUP_RESULT.FAILED;
      }
      wallet = summary(WALLET_STATUS.READY, wallet.address ?? payer, true);
      wallets = wallets.map((item) =>
        item.address === wallet.address ? wallet : item,
      );
      return BACKUP_RESULT.VERIFIED;
    },
  };
}
