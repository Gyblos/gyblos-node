// Coordinates desktop profile setup and orderly quit, without starting Electron.
import { chmodSync, lstatSync, mkdirSync, type Stats } from 'node:fs';

import { WALLET, WALLET_STORE_ERROR } from './constants';
import { WalletStoreError } from './store-error';

export interface ExistingWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  focus(): void;
}

export function focusExistingWindow(window: ExistingWindow) {
  if (window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.focus();
}

function ownerOnly(metadata: Stats) {
  if (process.platform === 'win32') return true;
  return (
    (metadata.mode & WALLET.PERMISSION_MASK) === WALLET.PRIVATE_DIRECTORY &&
    metadata.uid === process.getuid?.()
  );
}

export function prepareWalletProfile(path: string) {
  try {
    mkdirSync(path, { mode: WALLET.PRIVATE_DIRECTORY });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST'))
      throw error;
  }
  const metadata = lstatSync(path);
  if (!metadata.isDirectory() || metadata.isSymbolicLink())
    throw new WalletStoreError(WALLET_STORE_ERROR.PROFILE_INVALID);
  if (ownerOnly(metadata)) return;
  try {
    chmodSync(path, WALLET.PRIVATE_DIRECTORY);
  } catch {
    throw new WalletStoreError(WALLET_STORE_ERROR.PROFILE_INVALID);
  }
  if (!ownerOnly(lstatSync(path)))
    throw new WalletStoreError(WALLET_STORE_ERROR.PROFILE_INVALID);
}

export function waitForWalletBeforeQuit(
  pending: Promise<unknown> | (() => Promise<unknown>),
  quit: () => void,
) {
  let finished = false;
  let waiting = false;
  return (event: { preventDefault(): void }) => {
    if (finished) return;
    event.preventDefault();
    if (waiting) return;
    waiting = true;
    const complete = () => {
      finished = true;
      quit();
    };
    void (typeof pending === 'function' ? pending() : pending).then(
      complete,
      complete,
    );
  };
}
