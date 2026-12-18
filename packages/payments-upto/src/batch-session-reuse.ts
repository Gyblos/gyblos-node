import { canonicalJson } from '@gyblos/protocol';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';

import type { ObserverState } from './batch-session-observer';
import { readBatchRecord } from './batch-session-state';
import { verifyPaymentNetwork } from './seller-network';

export async function verifiedOpeningRecord(state: ObserverState) {
  await verifyPaymentNetwork(state.rpc, state.terms.network);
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
  if (channelId !== record.channelId)
    return sessionFail(SESSION_CODES.UNVERIFIED);
  return SESSION_STATES.OPEN;
}
