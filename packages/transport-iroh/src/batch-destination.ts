import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import type {
  BatchClientOptions,
  BatchDestination,
} from './batch-client-types';

export function checkDestination(
  destination: BatchDestination,
  sellerNodeId: string,
  options: BatchClientOptions,
) {
  const relay = destination.relayUrl();
  if (
    destination.id().toString() !== sellerNodeId ||
    (relay && !options.relayAllowed?.(relay)) ||
    (options.relayOnly && !relay)
  )
    throw new BatchChannelError(PAID_EXECUTION_CODES.PEER);
}
