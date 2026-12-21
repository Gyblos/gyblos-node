import { solanaChain } from '@gyblos/config/chain';
import type { SolanaNetwork } from '@gyblos/config/network';
import { buyerInitDefaults, initializeBuyer } from '@gyblos/node/buyer-init';
import { setupRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { SELLER_PROBE_CODES, SellerProbeError } from './constants';

export async function initProbe(network: SolanaNetwork) {
  try {
    const { nodeId } = await initializeBuyer(buyerInitDefaults(network), {
      environment: process.env,
      network,
      prepareRole: () =>
        setupRole({
          role: P2P_ROLES.BUYER,
          mint: solanaChain(network).usdc,
          walletFree: true,
        }),
    });
    return { nodeId };
  } catch {
    throw new SellerProbeError(SELLER_PROBE_CODES.INIT);
  }
}
