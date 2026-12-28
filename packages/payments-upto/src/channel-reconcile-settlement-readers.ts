import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';

import {
  observerState,
  readSettlement,
  type BatchObserverOptions,
} from './channel-reconcile-evidence-observer';

export function historicalSettlement(
  {
    paths,
    rpcUrl,
    terms,
  }: Pick<BatchObserverOptions, 'paths' | 'rpcUrl' | 'terms'>,
  channelId: string,
  signal?: AbortSignal,
) {
  const state = observerState({ paths, rpcUrl, terms, unreadRefund: true });
  return readSettlement(state)(channelId, signal);
}

export function renewalSettlementReader({
  paths,
  rpcUrl,
  rpc,
}: Omit<BatchObserverOptions, 'terms'>) {
  return (terms: PaymentSessionTerms, channelId: string) =>
    readSettlement(
      observerState({ paths, rpcUrl, rpc, terms, unreadRefund: true }),
    )(channelId);
}
