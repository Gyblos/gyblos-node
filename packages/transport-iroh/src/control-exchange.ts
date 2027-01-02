import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import type {
  BatchClientOptions,
  BatchConnection,
  BatchDestination,
  BatchEndpoint,
  BatchTarget,
} from './batch-client-types';
import { checkDestination } from './batch-destination';
import { HTTP_OVER_IROH } from './constants';
import { readControlFrame, writeControlFrame } from './control-io';
import { relayOnlyAllows } from './paths';

interface ControlFrames {
  alpn: string;
  requestBytes: number;
  replyBytes: number;
}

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

export function createControlExchange<Remote extends BatchDestination>(
  endpoint: BatchEndpoint<Remote>,
  destination: BatchTarget<Remote>,
  sellerNodeId: string,
  options: BatchClientOptions,
  { alpn, requestBytes, replyBytes }: ControlFrames,
) {
  let connecting: Promise<BatchConnection> | undefined;
  let resolving: Promise<Remote> | undefined;
  const lifetime = new AbortController();
  const drop = () => {
    void connecting?.then(
      (connection) => connection.close(HTTP_OVER_IROH.streamCloseCode, []),
      () => undefined,
    );
    connecting = undefined;
  };
  const close = () => {
    lifetime.abort();
    drop();
  };
  const connect = async () => {
    if (lifetime.signal.aborted)
      throw new BatchChannelError(PAID_EXECUTION_CODES.PEER);
    const remote =
      typeof destination === 'function'
        ? await (resolving ??= destination(lifetime.signal))
        : destination;
    if (lifetime.signal.aborted)
      throw new BatchChannelError(PAID_EXECUTION_CODES.PEER);
    checkDestination(remote, sellerNodeId, options);
    connecting ??= endpoint.connect(remote, [...Buffer.from(alpn)]);
    const connection = await connecting;
    trusted(connection, sellerNodeId, options);
    return connection;
  };
  return {
    async connect() {
      await connect();
    },
    async exchange(request: unknown): Promise<unknown> {
      const connection = await connect();
      const stream = await connection.openBi();
      trusted(connection, sellerNodeId, options);
      await writeControlFrame(stream, request, requestBytes);
      const reply = await readControlFrame(stream, replyBytes);
      trusted(connection, sellerNodeId, options);
      return reply;
    },
    drop,
    close,
  };
}
