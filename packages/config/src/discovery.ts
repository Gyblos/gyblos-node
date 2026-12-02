// Operator value: the default HTTP discovery index base URL (the apps/discovery-index Worker).
// The index is an untrusted cache; verification policy belongs to the discovery adapter and core.
import { SOLANA_NETWORKS } from './network';

export const DISCOVERY_INDEX_URLS = {
  [SOLANA_NETWORKS.DEVNET]: 'https://discovery.gyblos.com/v1',
  [SOLANA_NETWORKS.MAINNET]: 'https://discovery-mainnet.gyblos.com/v1',
} as const;

export const DISCOVERY_INDEX_URL = DISCOVERY_INDEX_URLS[SOLANA_NETWORKS.DEVNET];

// Explicit opt-in: starting a node alone does not publish to a public index.
export const SELLER_DISCOVERY = {
  enabledEnvironment: 'GYBLOS_DISCOVERY_PUBLISH',
  urlEnvironment: 'GYBLOS_DISCOVERY_URL',
  tickMs: 10_000,
  requestMs: 5_000,
  retryMs: 10_000,
  maxRetryMs: 60_000,
} as const;
