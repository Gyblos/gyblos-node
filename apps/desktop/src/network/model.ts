import {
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
  RELOAD_MS: 15000,
} as const;

export const NETWORK_DIAGNOSTICS = {
  component: 'desktop-network',
  operation: 'switch',
  phases: { SAVE: 'save', OPEN: 'open', RELOAD: 'reload' },
  codes: {
    SAVE_FAILED: 'NETWORK_SAVE_FAILED',
    OPEN_FAILED: 'NETWORK_OPEN_FAILED',
    RELOAD_FAILED: 'NETWORK_RELOAD_FAILED',
  },
} as const;
export type NetworkPhase =
  (typeof NETWORK_DIAGNOSTICS.phases)[keyof typeof NETWORK_DIAGNOSTICS.phases];

export function desktopNetworkName(value: unknown): SolanaNetwork | null {
  return parseDesktopNetwork({ network: value });
}
export function recordNetwork(caip2: string): SolanaNetwork {
  return caip2 === MAINNET ? SOLANA_NETWORKS.MAINNET : SOLANA_NETWORKS.DEVNET;
}
export function usdcMint(mint: string) {
  return mint === DEVNET_USDC || mint === MAINNET_USDC;
}
