import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';

import type { OpeningHints } from './batch-session-types';
import {
  observerState,
  readSettlement,
  type BatchObserverOptions,
} from './channel-reconcile-evidence-observer';
import { openingCache } from './channel-reconcile-evidence-reuse';

export function historicalSettlementReader() {
  const openings = openingCache();
  return (
    options: Pick<BatchObserverOptions, 'paths' | 'rpcUrl' | 'terms'>,
    channelId: string,
    signal?: AbortSignal,
  ) => {
    const { paths, rpcUrl, terms } = options;
    const state = observerState({ paths, rpcUrl, terms }, openings);
    return readSettlement(state, { forWrite: false })(channelId, signal);
  };
}

export function renewalSettlementReader({
  paths,
  rpcUrl,
  rpc,
}: Omit<BatchObserverOptions, 'terms'>) {
  const local: OpeningHints = new Map();
  return (terms: PaymentSessionTerms, channelId: string, hints = local) => {
    const state = observerState(
      { paths, rpcUrl, rpc, terms },
      openingCache(hints),
    );
    return readSettlement(state, { forWrite: true, renewal: true })(channelId);
  };
}
