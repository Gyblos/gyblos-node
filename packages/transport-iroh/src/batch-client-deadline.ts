import { TRANSPORT_TIMEOUTS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';

import type { BatchClientOptions } from './batch-client-types';

export function deadlineMs(options: BatchClientOptions, method: string) {
  if (method === BATCH_METHODS.EXECUTE)
    return options.requestMs ?? TRANSPORT_TIMEOUTS.requestMs;
  if (method === BATCH_METHODS.OPEN)
    return options.openMs ?? BATCH_SESSION_DEFAULTS.openMs;
  if (method === BATCH_METHODS.CLOSE)
    return options.closeMs ?? BATCH_SESSION_DEFAULTS.closeMs;
  return options.operationMs ?? BATCH_SESSION_DEFAULTS.operationMs;
}
