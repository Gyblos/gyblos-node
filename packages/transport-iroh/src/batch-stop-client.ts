import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  parseSessionStopReply,
  parseSessionStopRequest,
  SESSION_STOP,
  type SessionStopTarget,
} from '@gyblos/protocol/session-stop';

import type {
  BatchClientOptions,
  BatchConnection,
  BatchDestination,
  BatchEndpoint,
} from './batch-client-types';
import { HTTP_OVER_IROH } from './constants';
import { readControlFrame, writeControlFrame } from './control-io';
import { relayOnlyAllows } from './paths';

function trusted(
  connection: BatchConnection,
  sellerNodeId: string,
  options: BatchClientOptions,
) {
  if (
    connection.remoteId().toString() !== sellerNodeId ||
    (options.relayOnly && !relayOnlyAllows(connection))
  )
    throw new BatchChannelError(PAID_EXECUTION_CODES.PEER);
}

export function createSessionStopClient<Remote extends BatchDestination>(
  endpoint: BatchEndpoint<Remote>,
  destination: Remote,
  sellerNodeId: string,
  options: BatchClientOptions = {},
) {
  let connecting: Promise<BatchConnection> | undefined;
  let closed = false;
  const close = () => {
    closed = true;
    void connecting?.then(
      (connection) => connection.close(HTTP_OVER_IROH.streamCloseCode, []),
      () => undefined,
    );
  };
  const connect = async () => {
    const relay = destination.relayUrl();
    if (
      closed ||
      destination.id().toString() !== sellerNodeId ||
      (relay && !options.relayAllowed?.(relay)) ||
      (options.relayOnly && !relay)
    )
      throw new BatchChannelError(PAID_EXECUTION_CODES.PEER);
    connecting ??= endpoint.connect(destination, [
      ...Buffer.from(SESSION_STOP.alpn),
    ]);
    const connection = await connecting;
    trusted(connection, sellerNodeId, options);
    return connection;
  };
  return {
    async stop({
      channelId,
      requestId,
    }: SessionStopTarget): Promise<boolean> {
      const request = parseSessionStopRequest({
        version: SESSION_STOP.version,
        channelId,
        requestId,
      });
      const connection = await connect();
      const stream = await connection.openBi();
      trusted(connection, sellerNodeId, options);
      await writeControlFrame(stream, request, SESSION_STOP.frameBytes);
      const reply = await readControlFrame(stream, SESSION_STOP.frameBytes);
      trusted(connection, sellerNodeId, options);
      return parseSessionStopReply(reply).stopped;
    },
    close,
  };
}
