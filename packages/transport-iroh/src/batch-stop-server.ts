import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import type { SellerConnection as Connection } from '@gyblos/protocol/peer';
import {
  parseSessionStopRequest,
  SESSION_STOP,
} from '@gyblos/protocol/session-stop';

import type { BatchChannelService } from './batch-server';
import { HTTP_OVER_IROH, IROH_DEADLINES } from './constants';
import {
  controlDeadline,
  readControlFrame,
  writeControlFrame,
  type ControlStream,
} from './control-io';
import { handleIrohConnection } from './iroh-connection';

export async function serveSessionStop(
  stream: ControlStream,
  service: Pick<BatchChannelService, 'stop'>,
  peer: string,
  signal: AbortSignal,
  allowed: () => boolean,
  close: () => void,
) {
  await controlDeadline(
    async (current) => {
      const target = parseSessionStopRequest(
        await readControlFrame(stream, SESSION_STOP.frameBytes),
      );
      if (current.aborted || !allowed()) return close();
      await writeControlFrame(
        stream,
        {
          version: SESSION_STOP.version,
          stopped: service.stop?.(target, peer) ?? false,
        },
        SESSION_STOP.frameBytes,
      );
    },
    IROH_DEADLINES.ingressMs,
    close,
    signal,
  );
}

export function handleStopConnection(
  connection: Connection,
  service: Pick<BatchChannelService, 'stop'>,
  signal: AbortSignal,
  isClosed: () => boolean,
  allowed: () => boolean,
) {
  const close = () => connection.close(HTTP_OVER_IROH.streamCloseCode, []);
  return handleIrohConnection(
    connection,
    async (stream) => {
      if (!allowed()) return close();
      await serveSessionStop(
        stream,
        service,
        connection.remoteId().toString(),
        signal,
        allowed,
        close,
      );
    },
    isClosed,
    {
      idleMs: IROH_DEADLINES.ingressMs,
      receiveBytes: SESSION_STOP.frameBytes + CONTROL_LIMITS.prefixBytes,
    },
  );
}
