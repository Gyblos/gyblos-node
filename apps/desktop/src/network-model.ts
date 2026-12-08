import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';
import { controlObject } from '@gyblos/protocol/control-validation';

export const NETWORK_LABELS = {
  [SOLANA_NETWORKS.DEVNET]: 'Testnet',
  [SOLANA_NETWORKS.MAINNET]: 'Mainnet',
} as const satisfies Record<SolanaNetwork, string>;
export const NETWORK_SWITCH = { TIMEOUT_MS: 60000 } as const;
export const DESKTOP_NETWORKS = [
  SOLANA_NETWORKS.DEVNET,
  SOLANA_NETWORKS.MAINNET,
] as const;

export function parseDesktopNetwork(value: unknown): SolanaNetwork | null {
  try {
    const row = controlObject(value, ['network']);
    return DESKTOP_NETWORKS.find((network) => network === row.network) ?? null;
  } catch {
    return null;
  }
}
declare global {
  interface Window {
    desktopNetwork?: {
      current(): Promise<{ network: SolanaNetwork }>;
      select(network: SolanaNetwork): Promise<boolean>;
    };
  }
}
