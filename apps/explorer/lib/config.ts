// Owns the public, read-only sources the explorer reads. No secrets: everything here is public on purpose.
import { COLLECTOR_URLS } from '@gyblos/config/collector';
import { DISCOVERY_INDEX_URLS } from '@gyblos/config/discovery';
import {
  DEVNET,
  DEVNET_USDC,
  MAINNET,
  MAINNET_USDC,
  SOLANA_NETWORKS,
} from '@gyblos/config/network';

import { CHANNEL_PATH, DISCOVERY } from './constants';

const SOLANA_LOGO = '/tokens/solana.svg';

export const NETWORKS = {
  [SOLANA_NETWORKS.DEVNET]: {
    id: SOLANA_NETWORKS.DEVNET,
    label: 'Solana devnet',
    icon: SOLANA_LOGO,
    caip2: DEVNET,
    usdc: DEVNET_USDC,
    discoveryUrl:
      process.env.GYBLOS_DISCOVERY_URL ??
      DISCOVERY_INDEX_URLS[SOLANA_NETWORKS.DEVNET],
    collectorUrl:
      process.env.GYBLOS_COLLECTOR_URL ??
      COLLECTOR_URLS[SOLANA_NETWORKS.DEVNET],
    clusterQuery: `?cluster=${SOLANA_NETWORKS.DEVNET}`,
    storedKey: DISCOVERY.storedKey,
  },
  [SOLANA_NETWORKS.MAINNET]: {
    id: SOLANA_NETWORKS.MAINNET,
    label: 'Solana mainnet',
    icon: SOLANA_LOGO,
    caip2: MAINNET,
    usdc: MAINNET_USDC,
    discoveryUrl:
      process.env.GYBLOS_DISCOVERY_URL ??
      DISCOVERY_INDEX_URLS[SOLANA_NETWORKS.MAINNET],
    collectorUrl:
      process.env.GYBLOS_COLLECTOR_URL ??
      COLLECTOR_URLS[SOLANA_NETWORKS.MAINNET],
    clusterQuery: '',
    storedKey: `${DISCOVERY.storedKey}/${SOLANA_NETWORKS.MAINNET}`,
  },
} as const;
export type ExplorerNetwork = (typeof NETWORKS)[keyof typeof NETWORKS];

const SOLANA_EXPLORER = 'https://explorer.solana.com';

export const addressHref = (address: string) =>
  `/addresses/${encodeURIComponent(address)}`;

export const channelHref = (channel: string) =>
  `${CHANNEL_PATH}/${encodeURIComponent(channel)}`;

export const explorerAddressUrl = (address: string, network: ExplorerNetwork) =>
  `${SOLANA_EXPLORER}/address/${address}${network.clusterQuery}`;

export const explorerTxUrl = (signature: string, network: ExplorerNetwork) =>
  `${SOLANA_EXPLORER}/tx/${signature}${network.clusterQuery}`;

export const SITE_LINKS = {
  site: 'https://gyblos.tech',
  paper: 'https://gyblos.tech/paper',
  docs: 'https://docs.gyblos.com/en',
  github: 'https://github.com/Gyblos',
  x: 'https://x.com/gyblos',
} as const;

export const gistUrl = (github: { account: string; gist: string }) =>
  `https://gist.github.com/${github.account}/${github.gist}`;
