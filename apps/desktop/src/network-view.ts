import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';

import { NETWORK_LABELS } from './network-model';
import { recordNetwork } from './network/model';

const NETWORK_STATUS = {
  [SOLANA_NETWORKS.DEVNET]:
    NETWORK_LABELS[SOLANA_NETWORKS.DEVNET] + ' · test funds only',
  [SOLANA_NETWORKS.MAINNET]: NETWORK_LABELS[SOLANA_NETWORKS.MAINNET],
} as const satisfies Record<SolanaNetwork, string>;
const NETWORK_FOCUS_STEP: Readonly<Record<string, number>> = {
  ArrowLeft: -1,
  ArrowUp: -1,
  ArrowRight: 1,
  ArrowDown: 1,
};

export function networkLabel(caip2: string) {
  return NETWORK_LABELS[recordNetwork(caip2)];
}
export function networkStatus(network: SolanaNetwork | null) {
  return network === null ? 'Checking…' : NETWORK_STATUS[network];
}
export function solanaClusterLabel(caip2: string) {
  return 'Solana ' + recordNetwork(caip2);
}
export function chatPaymentLabel(policy: {
  network: string;
  maxAtomic: string;
}) {
  return policy.maxAtomic === '0'
    ? 'Free · Gyblos network'
    : 'x402 · ' + networkLabel(policy.network);
}
export function networkFocusIndex(
  key: string,
  index: number,
  count: number,
  modified = false,
) {
  const step = modified ? undefined : NETWORK_FOCUS_STEP[key];
  return step === undefined ? undefined : (index + step + count) % count;
}
