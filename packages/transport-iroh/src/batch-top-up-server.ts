import { batchError, batchFail } from '@gyblos/protocol/batch-channel';
import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { SellerConnection as Connection } from '@gyblos/protocol/peer';
import {
  parseSessionTopUpRequest,
  SESSION_TOP_UP,
  type SessionTopUpReply,
  type SessionTopUpRequest,
} from '@gyblos/protocol/session-top-up';

import type { BatchChannelService } from './batch-server';
import { HTTP_OVER_IROH, IROH_DEADLINES } from './constants';
import {
  controlDeadline,
  readControlFrame,
  writeControlFrame,
  type ControlStream,
} from './control-io';
import { handleIrohConnection } from './iroh-connection';

type TopUpService = Pick<BatchChannelService, 'topUp'>;

async function replyTo(
  service: TopUpService,
  { version, ...request }: SessionTopUpRequest,
  peer: string,
): Promise<SessionTopUpReply> {
  try {
    if (!service.topUp) return batchFail(SESSION_CODES.UNAVAILABLE);
    return { version, depositAtomic: await service.topUp(request, peer) };
  } catch (error) {
    return { version, error: { code: batchError(error).code } };
  }
}

export async function serveSessionTopUp(
  stream: ControlStream,
  service: TopUpService,
  peer: string,
  signal: AbortSignal,
  admit: (signal: AbortSignal) => Promise<void>,
  serve: () => () => void,
  allowed: () => boolean,
  close: () => void,
) {
  const request = await controlDeadline(
    async (current) => {
      const frame = await readControlFrame(stream, SESSION_TOP_UP.requestBytes);
      await admit(current);
      return parseSessionTopUpRequest(frame);
    },
    IROH_DEADLINES.ingressMs,
    close,
    signal,
  );
  if (signal.aborted || !allowed()) return close();
  const served = serve();
  try {
    const reply = await controlDeadline(
      () => replyTo(service, request, peer),
      IROH_DEADLINES.topUpMs,
      close,
      signal,
    );
    if (!allowed()) return close();
    await controlDeadline(
      () => writeControlFrame(stream, reply, SESSION_TOP_UP.replyBytes),
      IROH_DEADLINES.egressMs,
      close,
      signal,
    );
  } finally {
    served();
  }
}

export function handleTopUpConnection(
  connection: Connection,
  service: TopUpService,
  signal: AbortSignal,
  admit: (signal: AbortSignal) => Promise<void>,
  serve: () => () => void,
  isClosed: () => boolean,
  allowed: () => boolean,
) {
  const close = () => connection.close(HTTP_OVER_IROH.streamCloseCode, []);
  return handleIrohConnection(
    connection,
    async (stream) => {
      if (!allowed()) return close();
      await serveSessionTopUp(
        stream,
        service,
        connection.remoteId().toString(),
        signal,
        admit,
        serve,
        allowed,
        close,
      );
    },
    isClosed,
    {
      idleMs: IROH_DEADLINES.ingressMs,
      receiveBytes: SESSION_TOP_UP.requestBytes + CONTROL_LIMITS.prefixBytes,
    },
  );
}
