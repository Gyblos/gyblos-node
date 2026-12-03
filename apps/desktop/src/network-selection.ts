import type { SolanaNetwork } from '@gyblos/config/network';

import { parseDesktopNetwork } from './network-model';

export interface DesktopNetworkSnapshot {
  network: SolanaNetwork | null;
  pending: boolean;
}
export type DesktopNetworkStore = ReturnType<typeof createDesktopNetworkStore>;

export function createDesktopNetworkStore(
  bridge: Window['desktopNetwork'],
  reload: () => void,
) {
  const listeners = new Set<() => void>();
  let snapshot: DesktopNetworkSnapshot = { network: null, pending: false };
  const publish = (next: Partial<DesktopNetworkSnapshot>) => {
    snapshot = { ...snapshot, ...next };
    listeners.forEach((listener) => listener());
  };
  return {
    switchable: !!bridge,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => snapshot,
    async load() {
      const network = parseDesktopNetwork(
        await bridge?.current().catch(() => null),
      );
      if (network) publish({ network });
    },
    async select(next: SolanaNetwork) {
      if (!bridge || snapshot.pending) return false;
      if (next === snapshot.network) return true;
      publish({ pending: true });
      const selected = await bridge.select(next).catch(() => false);
      if (selected !== true) {
        publish({ pending: false });
        return false;
      }
      reload();
      return true;
    },
  };
}
