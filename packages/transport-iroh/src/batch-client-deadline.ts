import { TRANSPORT_TIMEOUTS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  BATCH_METHODS,
  BatchChannelError,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';

import type { BatchClientOptions } from './batch-client-types';

export function deadlineMs(options: BatchClientOptions, method: string) {
  if (method === BATCH_METHODS.EXECUTE)
    return options.requestMs ?? TRANSPORT_TIMEOUTS.requestMs;
  if (method === BATCH_METHODS.OPEN)
    return options.openMs ?? BATCH_SESSION_DEFAULTS.openMs;
  return options.operationMs ?? BATCH_SESSION_DEFAULTS.operationMs;
}

export async function resendPreparation<T>(
  send: () => Promise<T>,
  { method }: BatchChannelRequest,
  signal: AbortSignal,
  forget: (() => void) | undefined,
) {
  try {
    return await send();
  } catch (error) {
    if (
      method !== BATCH_METHODS.PREPARE ||
      !forget ||
      signal.aborted ||
      error instanceof BatchChannelError
    )
      throw error;
    forget();
    return send();
  }
}

export function track<T>(
  state: { pending: Set<Promise<unknown>> },
  promise: Promise<T>,
) {
  state.pending.add(promise);
  void promise.then(
    () => state.pending.delete(promise),
    () => state.pending.delete(promise),
  );
  return promise;
}
