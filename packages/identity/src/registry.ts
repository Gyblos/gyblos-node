import { address, type Address } from '@solana/kit';

import {
  DEVNET,
  DEVNET_GENESIS,
  IDENTITY_REGISTRY_DEVNET,
  IDENTITY_REGISTRY_MAINNET,
  MAINNET,
  MAINNET_GENESIS,
} from '@gyblos/config';

export interface IdentityRegistry {
  network: string;
  genesis: string;
  program: Address;
  rootConfig: Address;
  registryConfig: Address;
  collection: Address;
}

export function identityRegistry(chain: {
  caip2: string;
  genesis: string;
  identityRegistry: Record<
    'program' | 'rootConfig' | 'registryConfig' | 'collection',
    string
  >;
}): IdentityRegistry {
  const accounts = chain.identityRegistry;
  return {
    network: chain.caip2,
    genesis: chain.genesis,
    program: address(accounts.program),
    rootConfig: address(accounts.rootConfig),
    registryConfig: address(accounts.registryConfig),
    collection: address(accounts.collection),
  };
}

export const DEVNET_IDENTITY_REGISTRY = identityRegistry({
  caip2: DEVNET,
  genesis: DEVNET_GENESIS,
  identityRegistry: IDENTITY_REGISTRY_DEVNET,
});

export const MAINNET_IDENTITY_REGISTRY = identityRegistry({
  caip2: MAINNET,
  genesis: MAINNET_GENESIS,
  identityRegistry: IDENTITY_REGISTRY_MAINNET,
});
