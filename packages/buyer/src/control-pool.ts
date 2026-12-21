import type { ControlTransport } from '@gyblos/transport-iroh/control-client';

import { BUYER_SELECTION } from './constants';
import type { StaticControlSeller } from './selection-config';

export interface ControlPool {
  take(key: string): ControlTransport | undefined;
  give(key: string, transport: ControlTransport): Promise<void>;
}

async function retire(transport: ControlTransport) {
  try {
    await transport.close();
  } finally {
    await transport.settled?.();
  }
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
      const since = transport.idleSince?.() ?? null;
      const left = since === null ? 0 : idleMs - (performance.now() - since);
      const older = idle.get(key);
      if (left <= 0 || (!older && idle.size >= capacity))
        return retire(transport);
      if (older) clearTimeout(older.timer);
      const timer = setTimeout(() => {
        idle.delete(key);
        void retire(transport).catch(() => undefined);
      }, left);
      timer.unref();
      idle.set(key, { transport, timer });
      if (older) await retire(older.transport);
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
