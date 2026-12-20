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
  reopen(): Promise<void>;
  relaunch(): void;
  failed(phase: NetworkPhase): void;
}
export function networkSelector(ports: NetworkPorts) {
  let current = ports.initial;
  let switching = false;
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
          try {
            await ports.reopen();
          } catch {
            ports.failed(NETWORK_DIAGNOSTICS.phases.OPEN);
            ports.relaunch();
          }
          return false;
        }
        current = network;
        ports.relaunch();
        return true;
      } finally {
        switching = current !== ports.initial;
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
