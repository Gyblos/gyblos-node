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
  reload(): Promise<void>;
  relaunch(): void;
  failed(phase: NetworkPhase): void;
}
export function networkSelector(ports: NetworkPorts) {
  let current = ports.initial;
  let switching = false;
  async function reopen(network: SolanaNetwork) {
    try {
      await ports.open(network);
      return true;
    } catch {
      ports.failed(NETWORK_DIAGNOSTICS.phases.OPEN);
      ports.relaunch();
      return false;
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
        if (!(await reopen(network))) return true;
        try {
          await ports.reload();
        } catch {
          ports.failed(NETWORK_DIAGNOSTICS.phases.RELOAD);
          ports.relaunch();
        }
        return true;
      } finally {
        switching = false;
      }
    },
  };
}
export function awaitReload(
  start: (settle: (loaded: boolean) => void) => () => void,
  timeoutMs: number,
) {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let stop: (() => void) | undefined;
    const settle = (loaded: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stop?.();
      if (loaded) resolve();
      else reject(new Error('Window reload failed'));
    };
    const timer = setTimeout(() => settle(false), timeoutMs);
    try {
      const cleanup = start(settle);
      if (settled) cleanup();
      else stop = cleanup;
    } catch {
      settle(false);
    }
  });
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
