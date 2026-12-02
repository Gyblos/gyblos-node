import {
  DEVNET,
  DEVNET_USDC,
  MAINNET,
  MAINNET_USDC,
  SOLANA_NETWORKS,
  type SolanaNetwork,
} from '@gyblos/config/network';

import { parseDesktopNetwork } from '../network-model';

export const DESKTOP_NETWORK = {
  CURRENT_CHANNEL: 'desktop:network-current',
  SELECT_CHANNEL: 'desktop:network-select',
  MAX_BYTES: 256,
} as const;

export function desktopNetworkName(value: unknown): SolanaNetwork | null {
  return parseDesktopNetwork({ network: value });
}
export function usdcMint(mint: string) {
  return mint === DEVNET_USDC || mint === MAINNET_USDC;
}
export function usdcNetwork(policy: {
  network: string;
  mint: string;
}): SolanaNetwork | null {
  if (policy.network === DEVNET && policy.mint === DEVNET_USDC)
    return SOLANA_NETWORKS.DEVNET;
  if (policy.network === MAINNET && policy.mint === MAINNET_USDC)
    return SOLANA_NETWORKS.MAINNET;
  return null;
}
