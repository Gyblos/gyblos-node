import type { SolanaNetwork } from '@gyblos/config/network';

import {
  desktopNetworkName,
  NETWORK_DIAGNOSTICS,
  type NetworkPhase,
} from './model';

interface NetworkPorts {
  initial: SolanaNetwork;
  retire(): Promise<boolean>;
  persist(network: SolanaNetwork): Promise<void>;
  open(network: SolanaNetwork): Promise<void>;
  relaunch(): void;
  failed(phase: NetworkPhase): void;
}
export interface NetworkServiceRetirement {
  x402: {
    retire(): Promise<boolean>;
    close(): Promise<void>;
  } | null;
  portal: { close(): Promise<void> } | null;
  recovery: (() => void) | null;
  promo: (() => void) | null;
}
export async function retireDesktopNetworkServices(
  services: NetworkServiceRetirement,
) {
  const current = services.x402;
  if (!current || !(await current.retire())) return false;
  const portal = services.portal;
  if (portal) {
    try {
      await portal.close();
    } catch {
      return false;
    }
  }
  services.portal = null;
  services.x402 = null;
  services.recovery?.();
  services.recovery = null;
  services.promo?.();
  services.promo = null;
  await current.close().catch(() => {});
  return true;
}

export function networkSelector(ports: NetworkPorts) {
  let current = ports.initial;
  let switching = false;
  async function reopen(network: SolanaNetwork) {
    try {
      await ports.open(network);
    } catch {
      ports.failed(NETWORK_DIAGNOSTICS.phases.OPEN);
      ports.relaunch();
    }
  }
  return {
    current: () => current,
    async select(input: unknown) {
      const network = desktopNetworkName(input);
      if (!network || switching) return false;
      if (network === current) return true;
      switching = true;
      try {
        if (!(await ports.retire().catch(() => false))) return false;
        try {
          await ports.persist(network);
        } catch {
          ports.failed(NETWORK_DIAGNOSTICS.phases.SAVE);
          await reopen(current);
          return false;
        }
        current = network;
        await reopen(network);
        return true;
      } finally {
        switching = false;
      }
    },
  };
}
interface NetworkSender {
  sender: unknown;
  senderFrame: unknown;
}
export function networkHandlers(
  selector: Pick<ReturnType<typeof networkSelector>, 'current' | 'select'>,
  accepts: (event: NetworkSender) => boolean,
) {
  return {
    current: (event: NetworkSender, args: readonly unknown[]) =>
      accepts(event) && args.length === 0
        ? { network: selector.current() }
        : null,
    select: async (event: NetworkSender, args: readonly unknown[]) =>
      accepts(event) && args.length === 1 ? selector.select(args[0]) : false,
  };
}
