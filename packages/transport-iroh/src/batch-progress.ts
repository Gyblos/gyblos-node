import {
  AGENT_REQUEST_LIMITS,
  BATCH_METHODS,
  batchFail,
  requiresAgentLimits,
  type BatchChannelRequest,
  type BatchExecutionRequest,
} from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { IROH_DEADLINES } from './constants';

export function engineProgress(
  request: BatchChannelRequest,
  publish: () => Promise<void>,
) {
  if (
    request.method !== BATCH_METHODS.EXECUTE ||
    !requiresAgentLimits(request.params.input)
  )
    return undefined;
  let next = 0;
  return async () => {
    const now = performance.now();
    if (now < next) return;
    next = now + IROH_DEADLINES.engineProgressMs;
    await publish();
  };
}

export function clientProgress(
  request: BatchChannelRequest,
  refresh: () => void,
  onProgress?: (request: BatchExecutionRequest) => void,
) {
  const execution =
    request.method === BATCH_METHODS.EXECUTE ? request.params : undefined;
  const extended = !!execution && requiresAgentLimits(execution.input);
  let frames = 0;
  const renew = () => {
    refresh();
    if (execution) onProgress?.(execution);
  };
  return {
    text: renew,
    frame() {
      frames++;
      if (!extended || frames > AGENT_REQUEST_LIMITS.progressFrames)
        return batchFail(SESSION_CODES.LIMIT);
      renew();
    },
  };
}
