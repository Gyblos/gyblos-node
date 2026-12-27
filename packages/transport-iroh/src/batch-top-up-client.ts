import {
  parseSessionTopUpReply,
  parseSessionTopUpRequest,
  SESSION_TOP_UP,
  type SessionTopUp,
} from '@gyblos/protocol/session-top-up';

import type {
  BatchClientOptions,
  BatchDestination,
  BatchEndpoint,
  BatchTarget,
} from './batch-client-types';
import { createControlExchange } from './control-exchange';

export function createSessionTopUpClient<Remote extends BatchDestination>(
  endpoint: BatchEndpoint<Remote>,
  destination: BatchTarget<Remote>,
  sellerNodeId: string,
  options: BatchClientOptions = {},
) {
  const { connect, exchange, close } = createControlExchange(
    endpoint,
    destination,
    sellerNodeId,
    options,
    SESSION_TOP_UP,
  );
  return {
    connect,
    async topUp(target: SessionTopUp): Promise<string> {
      const request = parseSessionTopUpRequest({
        ...target,
        version: SESSION_TOP_UP.version,
      });
      return parseSessionTopUpReply(await exchange(request));
    },
    close,
  };
}
