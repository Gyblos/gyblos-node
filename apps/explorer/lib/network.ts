import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';

import { NETWORKS, type ExplorerNetwork } from './config';
import { COOKIE, NETWORK } from './constants';

export const mainnetOpen = (value: string | undefined) =>
  value === NETWORK.mainnetOn;

export const requestedNetwork = (
  cookie: string | undefined,
  open: boolean,
): ExplorerNetwork =>
  open && cookie !== SOLANA_NETWORKS.DEVNET
    ? NETWORKS.mainnet
    : NETWORKS.devnet;

export const publishedPath = (path: string, network: ExplorerNetwork) =>
  network.id === SOLANA_NETWORKS.MAINNET
    ? path
    : `${path}?${NETWORK.param}=${network.id}`;

export const refreshedNetworks = (open: boolean): ExplorerNetwork[] =>
  open ? [NETWORKS.devnet, NETWORKS.mainnet] : [NETWORKS.devnet];

export const urlNetwork = (
  value: string | null | undefined,
): SolanaNetwork | null =>
  Object.values(SOLANA_NETWORKS).find((network) => network === value) ?? null;

export function urlNetworkCookie(search: URLSearchParams, secure: boolean) {
  const value = urlNetwork(search.get(NETWORK.param));
  if (!value) return null;
  return {
    name: NETWORK.cookie,
    value,
    path: COOKIE.path,
    maxAge: COOKIE.maxAgeSeconds,
    sameSite: COOKIE.sameSite,
    secure,
  };
}
