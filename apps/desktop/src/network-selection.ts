import type { SolanaNetwork } from '@gyblos/config/network';

import { NETWORK_SWITCH, parseDesktopNetwork } from './network-model';

export interface DesktopNetworkSnapshot {
  network: SolanaNetwork | null;
  pending: boolean;
}
export type DesktopNetworkStore = ReturnType<typeof createDesktopNetworkStore>;

export function createDesktopNetworkStore(
  bridge: Window['desktopNetwork'],
  timeoutMs: number = NETWORK_SWITCH.TIMEOUT_MS,
) {
  const listeners = new Set<() => void>();
  let snapshot: DesktopNetworkSnapshot = { network: null, pending: false };
  const publish = (next: Partial<DesktopNetworkSnapshot>) => {
    snapshot = { ...snapshot, ...next };
    listeners.forEach((listener) => listener());
  };
  async function load() {
    const network = parseDesktopNetwork(
      await bridge?.current().catch(() => null),
    );
    if (network) publish({ network });
  }
  return {
    switchable: !!bridge,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => snapshot,
    load,
    async select(next: SolanaNetwork) {
      if (!bridge || snapshot.pending) return false;
      if (next === snapshot.network) return true;
      publish({ pending: true });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      });
      const selected = await Promise.race([
        bridge.select(next).catch(() => false),
        expired,
      ]);
      if (selected === true) await expired;
      clearTimeout(timer);
      publish({ pending: false });
      await load();
      return false;
    },
  };
}
