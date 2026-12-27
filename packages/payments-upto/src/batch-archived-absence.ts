import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import { recoverableRetiredGeneration } from './batch-session-history';
import type { BatchStore } from './batch-session-store';
import {
  channel,
  context,
  observerState,
  type BatchObserverOptions,
} from './channel-reconcile-evidence-observer';
import { evidenceReader } from './channel-reconcile-evidence-reader';
import { BATCH_BUYER_CHECKPOINTS } from './constants';
import { verifyPaymentNetwork } from './seller-network';

export async function channelAccountExists(
  rpc: Parameters<typeof evidenceReader>[0],
  channelId: string,
  network: string,
  signal?: AbortSignal,
  minSlot?: bigint,
) {
  const reader = evidenceReader(rpc, signal);
  await verifyPaymentNetwork(reader.sdk, network, reader.signal);
  const { context: at, value } = await reader.account(channelId, minSlot);
  return minSlot !== undefined && at.slot < minSlot
    ? sessionFail(SESSION_CODES.UNVERIFIED)
    : value !== null;
}

async function finalizedChannelAccount(
  options: BatchObserverOptions,
  external?: AbortSignal,
) {
  const state = observerState(options);
  return channel(state, await context(state, external));
}

export async function disproveArchivedAbsence(
  store: BatchStore,
  options: BatchObserverOptions,
  signal?: AbortSignal,
) {
  const record = store.read();
  if (!record.opening) return sessionFail(SESSION_CODES.UNVERIFIED);
  const account = await finalizedChannelAccount(options, signal);
  if (!account) return sessionFail(SESSION_CODES.UNVERIFIED);
  const candidate = structuredClone(record);
  delete candidate.pending[BATCH_BUYER_CHECKPOINTS.OPENING_ABSENT];
  delete candidate.pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT];
  if (!recoverableRetiredGeneration(candidate))
    return sessionFail(SESSION_CODES.UNVERIFIED);
  signal?.throwIfAborted();
  await store.update((state) => {
    delete state.pending[BATCH_BUYER_CHECKPOINTS.OPENING_ABSENT];
    delete state.pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT];
  }, true);
}
