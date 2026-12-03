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

import { DISCOVERY, NETWORK, PAGES } from './constants';

export const TOKEN_LOGOS = {
  USDC: '/tokens/usdc.svg',
  SOLANA: '/tokens/solana.svg',
} as const;
export type Token = keyof typeof TOKEN_LOGOS;

export const NETWORKS = {
  [SOLANA_NETWORKS.DEVNET]: {
    id: SOLANA_NETWORKS.DEVNET,
    label: 'Solana devnet',
    icon: TOKEN_LOGOS.SOLANA,
    caip2: DEVNET,
    usdc: DEVNET_USDC,
    discoveryUrl:
      process.env.GYBLOS_DISCOVERY_URL ?? DISCOVERY_INDEX_URLS.devnet,
    collectorUrl: process.env.GYBLOS_COLLECTOR_URL ?? COLLECTOR_URLS.devnet,
    clusterQuery: '?cluster=devnet',
    storedKey: DISCOVERY.storedKey,
  },
  [SOLANA_NETWORKS.MAINNET]: {
    id: SOLANA_NETWORKS.MAINNET,
    label: 'Solana mainnet',
    icon: TOKEN_LOGOS.SOLANA,
    caip2: MAINNET,
    usdc: MAINNET_USDC,
    discoveryUrl:
      process.env.GYBLOS_DISCOVERY_URL ?? DISCOVERY_INDEX_URLS.mainnet,
    collectorUrl: process.env.GYBLOS_COLLECTOR_URL ?? COLLECTOR_URLS.mainnet,
    clusterQuery: '',
    storedKey: `${DISCOVERY.storedKey}/${SOLANA_NETWORKS.MAINNET}`,
  },
} as const;
export type ExplorerNetwork = (typeof NETWORKS)[keyof typeof NETWORKS];

export const mainnetOpen = (value: string | undefined) =>
  value === NETWORK.mainnetOn;

export const requestedNetwork = (
  cookie: string | undefined,
  open: boolean,
): ExplorerNetwork =>
  open && cookie !== SOLANA_NETWORKS.DEVNET
    ? NETWORKS.mainnet
    : NETWORKS.devnet;

export const refreshedNetworks = (open: boolean): ExplorerNetwork[] =>
  open ? [NETWORKS.devnet, NETWORKS.mainnet] : [NETWORKS.devnet];

const SOLANA_EXPLORER = 'https://explorer.solana.com';

export const networkSwitchPath = (pathname: string) =>
  [PAGES.transactions, PAGES.sellers, PAGES.models].find((page) =>
    pathname.startsWith(`${page}/`),
  ) ?? null;

export const addressHref = (address: string) =>
  `/addresses/${encodeURIComponent(address)}`;

export const explorerAddressUrl = (address: string, network: ExplorerNetwork) =>
  `${SOLANA_EXPLORER}/address/${address}${network.clusterQuery}`;

export const explorerTxUrl = (signature: string, network: ExplorerNetwork) =>
  `${SOLANA_EXPLORER}/tx/${signature}${network.clusterQuery}`;

export const PAYMENT_PROGRAM_SOURCE_URL =
  'https://github.com/solana-foundation/payment-channels/tree/0c07d5751c8972abf6a219570a3f39a72f46f879';

export const SITE_LINKS = {
  site: 'https://gyblos.tech',
  paper: 'https://gyblos.tech/paper',
  docs: 'https://docs.gyblos.com/en',
  github: 'https://github.com/Gyblos',
  x: 'https://x.com/gyblos',
} as const;
export const HELP_TEXT = {
  tokens:
    'Input and output tokens of the receipts in the range, the same receipts as Requests, free and paid apart. Stats shows output tokens only.',
  verified:
    "A ✓ means the discovery index found the seller's NodeId in a gist of that GitHub account. It links the seller to the account; it does not identify a person or rate quality. A name in smaller type is chosen by the seller and is not verified.",
  channelTransactions:
    'Each row is one change to a Gyblos payment channel on Solana. Amount is what the buyer deposited, what was newly settled, what the seller side received (Paid out, in green) or what went back to the buyer. A payout also fills Gyblos fee, Program and To buyer. Do not add rows up: the same USDC can appear more than once.',
  sellerTransactions:
    'Channels whose payout recipient is the owner address this seller declared; the seller chooses that address, so it is not verified. Amount is what the buyer deposited, what was newly settled, what the seller side received (Paid out, in green) or what went back to the buyer; a payout also fills Gyblos fee, Program and To buyer. Do not add rows up.',
} as const;

export const gistUrl = (github: { account: string; gist: string }) =>
  `https://gist.github.com/${github.account}/${github.gist}`;
