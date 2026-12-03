import { SOLANA_NETWORKS } from '@gyblos/config/network';

import { NETWORKS, type ExplorerNetwork } from './config';
import { NETWORK } from './constants';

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
