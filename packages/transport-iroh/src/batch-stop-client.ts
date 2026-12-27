import {
  parseSessionStopReply,
  parseSessionStopRequest,
  SESSION_STOP,
  type SessionStopTarget,
} from '@gyblos/protocol/session-stop';

import type {
  BatchClientOptions,
  BatchDestination,
  BatchEndpoint,
  BatchTarget,
} from './batch-client-types';
import { createControlExchange } from './control-exchange';

export function createSessionStopClient<Remote extends BatchDestination>(
  endpoint: BatchEndpoint<Remote>,
  destination: BatchTarget<Remote>,
  sellerNodeId: string,
  options: BatchClientOptions = {},
) {
  const { exchange, close } = createControlExchange(
    endpoint,
    destination,
    sellerNodeId,
    options,
    {
      alpn: SESSION_STOP.alpn,
      requestBytes: SESSION_STOP.frameBytes,
      replyBytes: SESSION_STOP.frameBytes,
    },
  );
  return {
    async stop({ channelId, requestId }: SessionStopTarget): Promise<boolean> {
      const request = parseSessionStopRequest({
        version: SESSION_STOP.version,
        channelId,
        requestId,
      });
      return parseSessionStopReply(await exchange(request)).stopped;
    },
    close,
  };
}
