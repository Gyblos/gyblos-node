import { SOLANA_NETWORKS } from '@gyblos/config/network';

import { COLLECTOR_CHAINS, type CollectorChain } from './constants';

export function collectorChain(value: unknown): CollectorChain | undefined {
  if (value === undefined) return COLLECTOR_CHAINS[SOLANA_NETWORKS.DEVNET];
  return Object.values(COLLECTOR_CHAINS).find(
    (chain) => chain.network === value,
  );
}
