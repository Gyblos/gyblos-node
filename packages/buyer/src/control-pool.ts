import type { ControlTransport } from '@gyblos/transport-iroh/control-client';

import { BUYER_SELECTION } from './constants';
import type { StaticControlSeller } from './selection-config';

export interface ControlPool {
  take(key: string): ControlTransport | undefined;
  give(key: string, transport: ControlTransport): Promise<void>;
  close(): Promise<void>;
}

export function createControlPool(
  idleMs: number = BUYER_SELECTION.controlIdleMs,
  capacity: number = BUYER_SELECTION.maxSellers,
): ControlPool {
  const idle = new Map<
    string,
    { transport: ControlTransport; timer: ReturnType<typeof setTimeout> }
  >();
  return {
    take(key) {
      const entry = idle.get(key);
      if (!entry) return undefined;
      clearTimeout(entry.timer);
      idle.delete(key);
      return entry.transport;
    },
    async give(key, transport) {
      if (idle.has(key) || idle.size >= capacity) return transport.close();
      const timer = setTimeout(() => {
        idle.delete(key);
        void transport.close().catch(() => undefined);
      }, idleMs);
      timer.unref();
      idle.set(key, { transport, timer });
    },
    async close() {
      const closing = [...idle.values()].map((entry) => {
        clearTimeout(entry.timer);
        return entry.transport.close();
      });
      idle.clear();
      await Promise.allSettled(closing);
    },
  };
}

export function controlRouteKey(
  seller: StaticControlSeller,
  relayOnly: boolean,
): string {
  return JSON.stringify([
    seller.nodeId,
    seller.relayUrl,
    seller.directAddresses,
    relayOnly,
  ]);
}
