import { BatchChannelError } from '@gyblos/protocol/batch-channel';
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
  const { connect, exchange, drop, close } = createControlExchange(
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
  let refusals = 0;
  return {
    async stop({ channelId, requestId }: SessionStopTarget): Promise<boolean> {
      const request = parseSessionStopRequest({
        version: SESSION_STOP.version,
        channelId,
        requestId,
      });
      await connect();
      let reply: unknown;
      try {
        reply = await exchange(request);
      } catch (error) {
        if (error instanceof BatchChannelError) throw error;
        refusals++;
        drop();
        return false;
      }
      refusals = 0;
      return parseSessionStopReply(reply).stopped;
    },
    refusals: () => refusals,
    close,
  };
}
