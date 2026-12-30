import type { SellerConnection as Connection } from '@gyblos/protocol/peer';

import { HTTP_OVER_IROH, IROH_DEADLINES } from './constants';

const quietSince = new WeakMap<Connection, number>();
const unsigned = new WeakSet<Connection>();

export function markQuiet(connection: Connection, quiet: boolean) {
  if (quiet) quietSince.set(connection, performance.now());
  else quietSince.delete(connection);
}
export function markUnsigned(connection: Connection, waiting: boolean) {
  if (waiting) unsigned.add(connection);
  else unsigned.delete(connection);
}

export function createConnectionPlaces() {
  const places = new Map<Connection, { release(): void; counted: boolean }>();
  const leave = (connection: Connection) => {
    places.get(connection)?.release();
    places.delete(connection);
  };
  const close = (connection: Connection) =>
    connection.close(HTTP_OVER_IROH.streamCloseCode, []);
  return {
    take: (connection: Connection, release: () => void, counted: boolean) =>
      places.set(connection, { release, counted }),
    leave,
    oldestQuiet() {
      let since = performance.now() - IROH_DEADLINES.yieldPlaceMs;
      let oldest: Connection | undefined;
      for (const [connection, { counted }] of places) {
        const quiet = quietSince.get(connection);
        if (
          !counted ||
          quiet === undefined ||
          quiet > since ||
          unsigned.has(connection)
        )
          continue;
        since = quiet;
        oldest = connection;
      }
      const yielded = oldest;
      return (
        yielded &&
        (() => {
          close(yielded);
          leave(yielded);
        })
      );
    },
    closeAll() {
      for (const connection of places.keys()) close(connection);
    },
  };
}
