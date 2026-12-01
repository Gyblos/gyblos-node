import type { HomeEnvironment } from '@gyblos/config/home';
import { readBuyerKeyFile, removeBuyerKeyFile } from '@gyblos/node/buyer-payer';

import { createWalletLibrary } from './library';
import { walletSecret } from './paying-key';
import type { WalletProtection } from './protection';

export async function adoptBuyerKey(
  root: string,
  protection: WalletProtection,
  buyer: HomeEnvironment,
  signal: AbortSignal,
) {
  const legacy = await readBuyerKeyFile(buyer).catch(() => null);
  if (!legacy) return;
  try {
    await createWalletLibrary(root, protection).adopt(
      walletSecret(legacy.bytes, legacy.address),
      signal,
    );
  } catch {
    return;
  } finally {
    legacy.bytes.fill(0);
  }
  if (!signal.aborted)
    await removeBuyerKeyFile(buyer, legacy.address).catch(() => {});
}
