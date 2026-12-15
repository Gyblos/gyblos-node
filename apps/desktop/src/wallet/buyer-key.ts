import type { HomeEnvironment } from '@gyblos/config/home';
import { readBuyerKeyFile, removeBuyerKeyFile } from '@gyblos/node/buyer-payer';
import { loadRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import type { WalletReport } from './diagnostics';
import { createWalletLibrary } from './library';
import { walletSecret } from './paying-key';
import type { WalletProtection } from './protection';

async function paysFrom(buyer: HomeEnvironment, address: string) {
  const role = await loadRole(P2P_ROLES.BUYER, buyer);
  return role.role === P2P_ROLES.BUYER && role.buyer === address;
}

export async function adoptBuyerKey(
  root: string,
  protection: WalletProtection,
  buyer: HomeEnvironment,
  signal: AbortSignal,
  report?: WalletReport,
) {
  const legacy = await readBuyerKeyFile(buyer).catch(() => null);
  if (!legacy) return;
  const library = createWalletLibrary(root, protection, report);
  try {
    await library.adopt(walletSecret(legacy.bytes, legacy.address), signal);
  } catch {
    return;
  } finally {
    legacy.bytes.fill(0);
  }
  const named = await paysFrom(buyer, legacy.address).catch(() => null);
  if (named === null) return;
  if (
    named &&
    !(await library.select(legacy.address, signal).then(
      () => true,
      () => false,
    ))
  )
    return;
  if (!signal.aborted)
    await removeBuyerKeyFile(buyer, legacy.address).catch(() => {});
}
