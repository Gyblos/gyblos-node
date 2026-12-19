import {
  createUptoReceiptReader,
  UPTO_FINAL_COMMITMENT,
} from 'x402-upto-metered';

import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import type { BatchStore } from './batch-session-store';
import type { BatchPaths } from './batch-session-types';
import { observationSdk } from './buyer-observation-sdk';
import {
  context,
  landedSettlement,
  observerState,
  type BatchObserverOptions,
  type ObserverState,
} from './channel-reconcile-evidence-observer';

type Current = Awaited<ReturnType<typeof context>>;

async function fundedAfter(
  state: ObserverState,
  current: Current,
  settled: string,
): Promise<boolean> {
  const transactions = await current.signatures();
  const index = transactions.indexOf(settled);
  if (index === -1) return true;
  const { terms } = state;
  const receipts = createUptoReceiptReader(
    observationSdk(state.rpc, current.signal),
    UPTO_FINAL_COMMITMENT,
  );
  for (const transaction of transactions.slice(index + 1))
    if (
      (
        await receipts.transfer({
          transaction,
          channelId: current.record.channelId,
          mint: terms.mint,
          maxAtomic: terms.depositAtomic,
          payer: terms.buyer,
          payTo: terms.payTo,
          treasury: terms.treasury,
          required: true,
        })
      ).increased
    )
      return true;
  return false;
}

async function closedOnChain(
  options: BatchObserverOptions,
  channelId: string,
  signal: AbortSignal,
) {
  const state = observerState(options);
  const current = await context(state, signal);
  await current.signatures();
  if (channelId !== current.record.channelId) return undefined;
  const observed = await landedSettlement(state, current);
  if (!observed || (await fundedAfter(state, current, observed.transaction)))
    return undefined;
  return observed;
}

export async function refundedOpeningProof(
  store: BatchStore,
  options: Pick<BatchObserverOptions, 'rpcUrl' | 'rpc'>,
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
    (await closedOnChain(
      {
        terms: record.terms,
        paths,
        rpcUrl: options.rpcUrl,
        rpc: options.rpc,
      },
      record.channelId,
      signal,
    ).catch(() => {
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
