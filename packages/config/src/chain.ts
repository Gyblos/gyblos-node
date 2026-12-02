import {
  DEVNET_RPC_URL,
  MAINNET_RPC_URL,
  SOLANA_DEVNET_CAIP2,
  SOLANA_MAINNET_CAIP2,
  USDC_DEVNET_ADDRESS,
  USDC_MAINNET_ADDRESS,
} from '@x402/svm';

import { DISCOVERY_INDEX_URLS } from './discovery';
import {
  IDENTITY_REGISTRY_DEVNET,
  IDENTITY_REGISTRY_MAINNET,
} from './identity';
import {
  CHANNEL_PROGRAM,
  DEVNET_GENESIS,
  DEVNET_GYBLOS_TREASURY,
  SOLANA_NETWORKS,
  type SolanaNetwork,
} from './network';

export const MAINNET_GYBLOS_TREASURY =
  '4Ui1dfvqbFx9CtjXNcKajHdr7aKT1nbYRiYjB1s7umNy';

export const SOLANA_CHAINS = {
  [SOLANA_NETWORKS.DEVNET]: {
    network: SOLANA_NETWORKS.DEVNET,
    caip2: SOLANA_DEVNET_CAIP2,
    genesis: DEVNET_GENESIS,
    usdc: USDC_DEVNET_ADDRESS,
    anyMint: true,
    rpcUrl: DEVNET_RPC_URL,
    channelProgram: CHANNEL_PROGRAM,
    identityRegistry: IDENTITY_REGISTRY_DEVNET,
    feeTreasury: DEVNET_GYBLOS_TREASURY,
    discoveryUrl: DISCOVERY_INDEX_URLS[SOLANA_NETWORKS.DEVNET],
  },
  [SOLANA_NETWORKS.MAINNET]: {
    network: SOLANA_NETWORKS.MAINNET,
    caip2: SOLANA_MAINNET_CAIP2,
    genesis: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    usdc: USDC_MAINNET_ADDRESS,
    anyMint: false,
    rpcUrl: MAINNET_RPC_URL,
    channelProgram: CHANNEL_PROGRAM,
    identityRegistry: IDENTITY_REGISTRY_MAINNET,
    feeTreasury: MAINNET_GYBLOS_TREASURY,
    discoveryUrl: DISCOVERY_INDEX_URLS[SOLANA_NETWORKS.MAINNET],
  },
} as const;
export type SolanaChain = (typeof SOLANA_CHAINS)[SolanaNetwork];

export function solanaChain(network: SolanaNetwork): SolanaChain {
  return SOLANA_CHAINS[network];
}

export function chainForCaip2(caip2: string): SolanaChain | undefined {
  return Object.values(SOLANA_CHAINS).find((chain) => chain.caip2 === caip2);
}

export function gyblosFeeTreasury(caip2: string): string | undefined {
  return chainForCaip2(caip2)?.feeTreasury;
}

export function chainForMint(mint: string): SolanaChain {
  return (
    Object.values(SOLANA_CHAINS).find(
      (chain) => !chain.anyMint && chain.usdc === mint,
    ) ?? SOLANA_CHAINS[SOLANA_NETWORKS.DEVNET]
  );
}
