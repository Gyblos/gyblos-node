import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { BatchPoolPaths } from '@gyblos/config/home-payments';
import {
  BATCH_CHANNEL_STATUS,
  batchSessionObserver,
} from '@gyblos/payments-upto/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import type {
  PaymentSessionTerms,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

export type ObserveChannel = (
  paths: BatchPoolPaths['legacy'],
  terms: PaymentSessionTerms,
  channelId: string,
  signal: AbortSignal,
) => Promise<
  | typeof SESSION_STATES.OPEN
  | typeof SESSION_STATES.CLOSED
  | typeof BATCH_CHANNEL_STATUS.ADVANCED
>;
export function observeChannelAt(rpcUrl: string): ObserveChannel {
  const observers = new Map<string, ReturnType<typeof batchSessionObserver>>();
  return (paths, terms, channelId, signal) => {
    const key = [paths.state, channelId, canonicalJson(terms)].join('\0');
    let observer = observers.get(key);
    if (!observer) {
      if (observers.size >= BATCH_SESSION_DEFAULTS.maxSessions) {
        const oldest = observers.keys().next();
        if (!oldest.done) observers.delete(oldest.value);
      }
      observer = batchSessionObserver({ paths, terms, rpcUrl });
      observers.set(key, observer);
    }
    return observer.status(channelId, signal);
  };
}
