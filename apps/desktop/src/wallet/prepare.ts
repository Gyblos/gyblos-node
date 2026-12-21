// Explicitly approved access initializes only an absent or empty dedicated root.
// Any retained state is read without creating a replacement identity.
import { lstat, readdir, realpath, rmdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { HomeEnvironment } from '@gyblos/config/home';
import { desktopWalletLibraryOwnEntry } from '@gyblos/config/home-desktop';
import { buyerKeyFileReadable } from '@gyblos/node/buyer-payer';

import { adoptBuyerKey } from './buyer-key';
import {
  WALLET,
  WALLET_DIAGNOSTIC_CODES,
  WALLET_DIAGNOSTIC_PHASES,
  WALLET_LIBRARY_ERROR,
  WALLET_STATUS,
} from './constants';
import type { WalletReport } from './diagnostics';
import { checkWalletRoot, isMissing, syncWalletDirectory } from './files';
import { createWalletLibrary, WalletLibraryError } from './library';
import { isAbandonedLibraryEntry } from './library-files';
import type { WalletProtection } from './protection';
import { createWalletService } from './service';
import { unavailableCollection, type WalletCollection } from './settings-model';

export async function readWalletCollection(
  root: string,
  protection: WalletProtection | null,
  report?: WalletReport,
): Promise<WalletCollection> {
  const result = await createWalletLibrary(root, protection, report).summary();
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
export async function emptyRoot(root: string, clear = true) {
  try {
    await checkWalletRoot(root);
  } catch (error) {
    if (isMissing(error)) return true;
    throw error;
  }
  const canonical = await realpath(root);
  const names: string[] = [];
  for (const name of await readdir(root))
    if (
      !desktopWalletLibraryOwnEntry(name) ||
      !(await isAbandonedLibraryEntry(join(canonical, name)))
    )
      names.push(name);
  if (names.length === 1 && names[0] === WALLET.DIRECTORY) {
    if (clear) return clearEmptyMarker(root);
    const directory = join(root, WALLET.DIRECTORY);
    return (
      (await lstat(directory)).isDirectory() &&
      (await readdir(directory)).length === 0
    );
  }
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
export async function walletPresence(root: string) {
  try {
    if (await emptyRoot(root, false)) return false;
    const directory = join(root, WALLET.DIRECTORY);
    if (!(await lstat(directory)).isDirectory()) return null;
    return (await lstat(join(directory, WALLET.RECORD))).isFile() ? true : null;
  } catch (error) {
    if (!isMissing(error)) return null;
    try {
      await lstat(root);
      return null;
    } catch (missing) {
      return isMissing(missing) ? false : null;
    }
  }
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
function autoUnlockFailed(signal: AbortSignal, report?: WalletReport) {
  if (!signal.aborted)
    report?.(
      WALLET_DIAGNOSTIC_PHASES.READ,
      WALLET_DIAGNOSTIC_CODES.AUTO_UNLOCK_FAILED,
    );
  return null;
}
export async function unlockExistingWallet(
  root: string,
  protection: WalletProtection | null,
  signal: AbortSignal,
  buyer?: HomeEnvironment,
  report?: WalletReport,
): Promise<WalletCollection | null> {
  if (signal.aborted || !protection) return null;
  try {
    if (!(await storedWallet(root))) return null;
    if (buyer && (await buyerKeyFileReadable(buyer))) return null;
    if (!(await protection.available()))
      return autoUnlockFailed(signal, report);
    if (signal.aborted) return null;
    return await readWalletCollection(root, protection, report);
  } catch {
    return autoUnlockFailed(signal, report);
  }
}
export async function prepareDesktopWallet(
  root: string,
  protection: WalletProtection | null,
  signal: AbortSignal,
  buyer?: HomeEnvironment,
  report?: WalletReport,
  existingOnly = false,
) {
  if (signal.aborted || !protection) return unavailableCollection();
  try {
    if (!(await protection.available()) || signal.aborted)
      return unavailableCollection();
    if (existingOnly && !(await walletPresence(root)))
      return unavailableCollection();
    const initialize = !existingOnly && (await emptyRoot(root));
    if (signal.aborted) return unavailableCollection();
    if (initialize) {
      const created = await createWallet(root, protection, report);
      if (created.wallet.status !== WALLET_STATUS.READY) return created;
    }
    if (buyer)
      await adoptBuyerKey(root, protection, buyer, signal, report).catch(
        () => false,
      );
    if (signal.aborted) return unavailableCollection();
    return await readWalletCollection(root, protection, report);
  } catch (error) {
    return signal.aborted
      ? unavailableCollection()
      : failedWalletCollection(error);
  }
}
