import type { createSolanaRpc } from '@solana/kit';

import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { batchSessionObserver } from './batch-session-observer';
import type { BatchStore } from './batch-session-store';
import type { BatchPaths } from './batch-session-types';

export async function refundedOpeningProof(
  store: BatchStore,
  options: { rpcUrl: string; rpc?: ReturnType<typeof createSolanaRpc> },
  paths: BatchPaths,
  signal: AbortSignal,
): Promise<boolean> {
  const record = store.read();
  if (
    !record.channelId ||
    record.cumulativeAtomic !== '0' ||
    Object.keys(record.requests).length > 0
  )
    return false;
  const observed =
    record.settlement ??
    (await batchSessionObserver({
      terms: record.terms,
      paths,
      rpcUrl: options.rpcUrl,
      rpc: options.rpc,
    })
      .settlement(record.channelId, signal, true)
      .catch(() => {
        signal.throwIfAborted();
        return undefined;
      }));
  if (
    !observed ||
    observed.chargedAtomic !== '0' ||
    observed.refundedAtomic !== record.terms.depositAtomic
  )
    return false;
  if (record.settlement === null || record.state !== SESSION_STATES.CLOSED)
    await store.update((state) => {
      state.settlement = observed;
      state.state = SESSION_STATES.CLOSED;
    });
  return true;
}
