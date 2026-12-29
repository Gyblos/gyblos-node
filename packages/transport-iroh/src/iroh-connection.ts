// Serves the streams of one accepted Iroh connection with idle and lifetime limits.
import type { BiStream, Connection } from '@number0/iroh';

import { TRANSPORT_LIMITS } from '@gyblos/config';

import { HTTP_OVER_IROH, IROH_DEADLINES } from './constants';
import { markQuiet } from './quiet-places';

export function boundStreams(connection: Connection, receiveBytes: number) {
  connection.setReceiveWindow(
    BigInt(receiveBytes) * BigInt(TRANSPORT_LIMITS.maxPeerConcurrent),
  );
  connection.setMaxConcurrentBiStreams(
    BigInt(TRANSPORT_LIMITS.maxPeerConcurrent),
  );
  connection.setMaxConcurrentUniStreams(0n);
}

export async function handleIrohConnection(
  connection: Connection,
  respond: (stream: BiStream) => Promise<void>,
  isClosed: () => boolean,
  options: { idleMs?: number; receiveBytes?: number; first?: BiStream } = {},
) {
  let inFlight = 0;
  let retiring = false;
  let finished = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const closeIfIdle = () => {
    if (inFlight === 0) connection.close(HTTP_OVER_IROH.streamCloseCode, []);
  };
  const armIdle = () => {
    clearTimeout(idle);
    if (inFlight === 0 && !isClosed() && !finished) {
      markQuiet(connection, true);
      if (retiring) closeIfIdle();
      else
        idle = setTimeout(
          closeIfIdle,
          options.idleMs ?? IROH_DEADLINES.connectionIdleMs,
        );
    }
  };
  const lifetime = setTimeout(() => {
    retiring = true;
    closeIfIdle();
  }, IROH_DEADLINES.connectionLifetimeMs);
  try {
    boundStreams(
      connection,
      options.receiveBytes ??
        HTTP_OVER_IROH.bodyBytes + HTTP_OVER_IROH.headerBytes,
    );
    armIdle();
    let { first } = options;
    while (!isClosed()) {
      const stream = first ?? (await connection.acceptBi());
      first = undefined;
      if (retiring) {
        void stream.recv
          .stop(HTTP_OVER_IROH.streamCloseCode)
          .catch(() => undefined);
        void stream.send
          .reset(HTTP_OVER_IROH.streamCloseCode)
          .catch(() => undefined);
        closeIfIdle();
        continue;
      }
      clearTimeout(idle);
      inFlight++;
      markQuiet(connection, false);
      void respond(stream)
        .catch(() => connection.close(HTTP_OVER_IROH.streamCloseCode, []))
        .finally(() => {
          inFlight--;
          armIdle();
        });
    }
  } catch {
    /* Closing a connection wakes pending native stream reads. */
  } finally {
    clearTimeout(idle);
    clearTimeout(lifetime);
    finished = true;
  }
}
