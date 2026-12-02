import { COLLECTOR_CHAINS, type CollectorChain } from './constants';

export function collectorChain(value: unknown): CollectorChain | undefined {
  if (value === undefined) return COLLECTOR_CHAINS.devnet;
  return Object.values(COLLECTOR_CHAINS).find(
    (chain) => chain.network === value,
  );
}
