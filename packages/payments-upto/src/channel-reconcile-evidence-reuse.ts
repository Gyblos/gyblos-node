import { canonicalJson } from '@gyblos/protocol';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';

import { readBatchRecord } from './batch-session-state';
import type { BatchRecord } from './batch-session-types';
import type { ObserverState } from './channel-reconcile-evidence-observer';
import { verifyPaymentNetwork, type PaymentGenesisRpc } from './seller-network';

export function openingProofKey(record: BatchRecord) {
  return record.channelId + '\0' + canonicalJson(record.opening);
}

export async function verifiedOpeningRecord(
  state: ObserverState,
  signal?: AbortSignal,
  rpc: PaymentGenesisRpc = state.rpc,
) {
  await verifyPaymentNetwork(rpc, state.terms.network, signal);
  const record = await readBatchRecord(
    state.options.paths,
    state.options.generationChannelId,
  );
  if (
    !record?.opening ||
    canonicalJson(record.terms) !== canonicalJson(state.terms)
  )
    return sessionFail(SESSION_CODES.UNVERIFIED);
  return record;
}

export async function reusedStatus(state: ObserverState, channelId: string) {
  const record = await verifiedOpeningRecord(state);
  if (record.state !== SESSION_STATES.OPEN || channelId !== record.channelId)
    return sessionFail(SESSION_CODES.UNVERIFIED);
  if (state.provenSettlement === openingProofKey(record))
    return SESSION_STATES.CLOSED;
  return SESSION_STATES.OPEN;
}
