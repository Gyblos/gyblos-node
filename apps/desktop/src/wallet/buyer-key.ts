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
  keepSelection = false,
) {
  const legacy = await readBuyerKeyFile(buyer);
  if (!legacy) return true;
  const library = createWalletLibrary(root, protection, report);
  try {
    await library.adopt(walletSecret(legacy.bytes, legacy.address), signal);
  } finally {
    legacy.bytes.fill(0);
  }
  const named = await paysFrom(buyer, legacy.address);
  if (!keepSelection && named) await library.select(legacy.address, signal);
  if (signal.aborted) return false;
  await removeBuyerKeyFile(buyer, legacy.address);
  return true;
}
