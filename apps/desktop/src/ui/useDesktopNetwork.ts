import { useSyncExternalStore } from 'react';

import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';

import { parseDesktopNetwork } from '../network-model';

const listeners = new Set<() => void>();
let current: SolanaNetwork = SOLANA_NETWORKS.DEVNET;
let requested = false;
function publish(next: SolanaNetwork) {
  current = next;
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!requested && window.desktopNetwork) {
    requested = true;
    void window.desktopNetwork
      .current()
      .then((value) => {
        const network = parseDesktopNetwork(value);
        if (network) publish(network);
      })
      .catch(() => undefined);
  }
  return () => {
    listeners.delete(listener);
  };
}
export function useDesktopNetwork() {
  const network = useSyncExternalStore(subscribe, () => current);
  return {
    network,
    switchable: !!window.desktopNetwork,
    async select(next: SolanaNetwork) {
      if (next === current) return true;
      const selected = await window.desktopNetwork
        ?.select(next)
        .catch(() => false);
      if (!selected) return false;
      location.reload();
      return true;
    },
  };
}
