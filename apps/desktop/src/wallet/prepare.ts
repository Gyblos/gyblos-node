// Explicitly approved access initializes only an absent or empty dedicated root.
// Any retained state is read without creating a replacement identity.
import { lstat, readdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { HomeEnvironment } from '@gyblos/config/home';
import { buyerKeyFilePresent } from '@gyblos/node/buyer-payer';

import { adoptBuyerKey } from './buyer-key';
import { WALLET, WALLET_LIBRARY_ERROR, WALLET_STATUS } from './constants';
import type { WalletReport } from './diagnostics';
import { checkWalletRoot, isMissing, syncWalletDirectory } from './files';
import { createWalletLibrary, WalletLibraryError } from './library';
import type { WalletProtection } from './protection';
import { createWalletService } from './service';
import { unavailableCollection, type WalletCollection } from './settings-model';

export async function readWalletCollection(
  root: string,
  protection: WalletProtection | null,
): Promise<WalletCollection> {
  const result = await createWalletLibrary(root, protection).summary();
  const wallet = result.wallets.find(
    (item) => item.address === result.activeAddress,
  );
  if (!wallet)
    throw new WalletLibraryError(WALLET_LIBRARY_ERROR.RECOVERY_REQUIRED);
  return { wallet, wallets: result.wallets };
}
export function failedWalletCollection(error: unknown) {
  return unavailableCollection(
    error instanceof WalletLibraryError &&
      (error.code === WALLET_LIBRARY_ERROR.UNAVAILABLE ||
        error.code === WALLET_LIBRARY_ERROR.BUSY)
      ? WALLET_STATUS.UNAVAILABLE
      : WALLET_STATUS.RECOVERY_REQUIRED,
  );
}
async function clearEmptyMarker(root: string) {
  try {
    await rmdir(join(root, WALLET.DIRECTORY));
  } catch {
    return false;
  }
  await syncWalletDirectory(root);
  return true;
}
async function emptyRoot(root: string) {
  try {
    await checkWalletRoot(root);
  } catch (error) {
    if (isMissing(error)) return true;
    throw error;
  }
  const names = await readdir(root);
  if (names.length === 1 && names[0] === WALLET.DIRECTORY)
    return clearEmptyMarker(root);
  return names.length === 0;
}
async function createWallet(
  root: string,
  protection: WalletProtection,
  report?: WalletReport,
) {
  const created = await createWalletService(
    root,
    protection,
    undefined,
    report,
  ).summary();
  if (
    created.status === WALLET_STATUS.RECOVERY_REQUIRED &&
    (await clearEmptyMarker(root))
  )
    return unavailableCollection();
  return { wallet: created, wallets: [] };
}
async function storedWallet(root: string) {
  try {
    await lstat(join(root, WALLET.DIRECTORY, WALLET.RECORD));
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}
export async function unlockExistingWallet(
  root: string,
  protection: WalletProtection | null,
  signal: AbortSignal,
  buyer?: HomeEnvironment,
): Promise<WalletCollection | null> {
  if (signal.aborted || !protection) return null;
  try {
    if (
      !(await storedWallet(root)) ||
      !(await protection.available()) ||
      signal.aborted ||
      (buyer && (await buyerKeyFilePresent(buyer)))
    )
      return null;
    return await readWalletCollection(root, protection);
  } catch {
    return null;
  }
}
export async function prepareDesktopWallet(
  root: string,
  protection: WalletProtection | null,
  signal: AbortSignal,
  buyer?: HomeEnvironment,
  report?: WalletReport,
) {
  if (signal.aborted || !protection) return unavailableCollection();
  try {
    if (!(await protection.available()) || signal.aborted)
      return unavailableCollection();
    const initialize = await emptyRoot(root);
    if (signal.aborted) return unavailableCollection();
    if (initialize) {
      const created = await createWallet(root, protection, report);
      if (created.wallet.status !== WALLET_STATUS.READY) return created;
    }
    if (buyer) await adoptBuyerKey(root, protection, buyer, signal);
    if (signal.aborted) return unavailableCollection();
    return await readWalletCollection(root, protection);
  } catch (error) {
    return signal.aborted
      ? unavailableCollection()
      : failedWalletCollection(error);
  }
}
