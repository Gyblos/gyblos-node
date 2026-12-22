import type { Connection } from '@number0/iroh';

import { HTTP_OVER_IROH } from './constants';
import { answering } from './iroh-connection';

interface Held {
  connection: Connection;
  release: () => void;
}

export function createQuietConnections() {
  const held = new Map<string, Held>();
  return {
    replace(slot: string) {
      const current = held.get(slot);
      if (!current || answering(current.connection)) return;
      held.delete(slot);
      current.connection.close(HTTP_OVER_IROH.streamCloseCode, []);
      current.release();
    },
    hold(slot: string, connection: Connection, release: () => void) {
      const mine = { connection, release };
      held.set(slot, mine);
      return () => {
        if (held.get(slot) === mine) held.delete(slot);
        release();
      };
    },
  };
}
