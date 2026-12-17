import type {
  BatchBuyerPool,
  BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import { verifyUnsentPoolQuote } from './buyer-channel-prepare';
import { closeSeller, type summarizePool } from './buyer-pool-summary';
import type { PoolState } from './buyer-session-pool';
import {
  freeIdleDeposits,
  idleOpenChannels,
  mayFreeIdleDeposits,
  newSessionTerms,
  openingTerms,
} from './session-policy';

type SummaryPorts = Parameters<typeof summarizePool>[0];

export function openingWithRelease<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  pool: BatchBuyerPool,
  quote: SignedOfferV2,
  signal: AbortSignal,
  manager: (
    state: PoolState<Remote>,
    entry: BatchPoolEntry,
  ) => ReturnType<SummaryPorts['host']>,
) {
  const ports: SummaryPorts = {
    ...state.options,
    pool: async () => pool,
    host: (entry) => manager(state, entry),
    touch: state.admission.touch,
    lifetime: state.lifetime.signal,
    operationMs: state.operationMs,
  };
  return openingTerms(
    state,
    pool,
    quote,
    signal,
    mayFreeIdleDeposits(state.options.policy)
      ? releaser(state, pool, quote, signal, ports)
      : undefined,
  );
}

function releaser<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  pool: BatchBuyerPool,
  quote: SignedOfferV2,
  signal: AbortSignal,
  ports: SummaryPorts,
) {
  return async (available: bigint, target: bigint) => {
    const now = state.options.now();
    await verifyUnsentPoolQuote(
      quote,
      newSessionTerms(quote, state.options.policy, now),
      state.options.endpoint.id().toString(),
      now,
    );
    return freeIdleDeposits({
      sellerNodeId: quote.offer.nodeId,
      candidates: idleOpenChannels(await pool.list(), {
        sellerNodeId: quote.offer.nodeId,
        now,
        busy: (id) =>
          state.admission.leases.has(id) || state.admission.touching(id),
      }),
      available,
      target,
      signal,
      close: async (entry) =>
        (await closeSeller(ports, entry.terms.sellerNodeId, signal)).settlement,
    });
  };
}
