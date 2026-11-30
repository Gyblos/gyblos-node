import type { HomeEnvironment } from '@gyblos/config/home';
import { readBuyerKeyFile, removeBuyerKeyFile } from '@gyblos/node/buyer-payer';

import { WALLET_LIBRARY_ERROR } from './constants';
import { createWalletLibrary, WalletLibraryError } from './library';
import { walletSecret } from './paying-key';
import type { WalletProtection } from './protection';
import { createWalletRestorer } from './restore';

export async function adoptBuyerKey(
  root: string,
  protection: WalletProtection,
  buyer: HomeEnvironment,
  initialize: boolean,
  signal: AbortSignal,
) {
  let legacy: Awaited<ReturnType<typeof readBuyerKeyFile>> = null;
  try {
    legacy = await readBuyerKeyFile(buyer);
    if (!legacy) return false;
    const secret = walletSecret(legacy.bytes, legacy.address);
    if (initialize)
      await createWalletRestorer(root, protection).install(secret, signal);
    else await createWalletLibrary(root, protection).adopt(secret, signal);
    signal.throwIfAborted();
    await removeBuyerKeyFile(buyer, legacy.address);
    return true;
  } catch {
    throw new WalletLibraryError(WALLET_LIBRARY_ERROR.UNAVAILABLE);
  } finally {
    legacy?.bytes.fill(0);
  }
}
