import type { Connection } from '@number0/iroh';

import { HTTP_OVER_IROH } from './constants';

interface HeldConnection {
  serving: number;
  stopped: boolean;
  release(): void;
}

export function createPeerConnections() {
  const held = new Map<string, HeldConnection>();
  return {
    hold(slot: string, connection: Connection, leases: (() => void)[]) {
      const mine: HeldConnection = {
        serving: 0,
        stopped: false,
        release() {
          connection.close(HTTP_OVER_IROH.streamCloseCode, []);
          for (const release of leases) release();
        },
      };
      held.set(slot, mine);
      return {
        serve() {
          mine.serving++;
          return () => {
            mine.serving--;
            if (mine.serving === 0) mine.stopped = false;
          };
        },
        end() {
          if (held.get(slot) === mine) held.delete(slot);
        },
      };
    },
    stopped(slot: string) {
      const current = held.get(slot);
      if (current) current.stopped = current.serving > 0;
    },
    replace(slot: string) {
      const current = held.get(slot);
      if (current && (current.serving === 0 || current.stopped))
        current.release();
    },
  };
}
