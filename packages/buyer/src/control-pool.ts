import type { ControlTransport } from '@gyblos/transport-iroh/control-client';

import type { StaticControlSeller } from './selection-config';

export interface ControlPool {
  take(key: string): ControlTransport | undefined;
  give(key: string, transport: ControlTransport): Promise<void>;
  close(): Promise<void>;
}

export function createControlPool(
  _idleMs: number,
  _capacity: number,
): ControlPool {
  return {
    take: () => undefined,
    give: async () => undefined,
    close: async () => undefined,
  };
}

export function controlRouteKey(
  seller: StaticControlSeller,
  _relayOnly: boolean,
): string {
  return seller.nodeId;
}
