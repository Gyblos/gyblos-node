import {
  WALLET_STORE_ERROR_MESSAGES,
  type WalletStoreErrorCode,
} from './constants';

export class WalletStoreError extends Error {
  constructor(readonly code: WalletStoreErrorCode) {
    super(WALLET_STORE_ERROR_MESSAGES[code]);
    this.name = 'WalletStoreError';
  }
}
