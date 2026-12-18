import { canonicalJson } from '@gyblos/protocol';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';

import type { ObserverState } from './batch-session-observer';
import { readBatchRecord } from './batch-session-state';
import type { BatchRecord } from './batch-session-types';
import { verifyPaymentNetwork } from './seller-network';

export async function reusedStatus(
  state: ObserverState,
  channelId: string,
  openingKey: (record: BatchRecord) => string,
) {
  await verifyPaymentNetwork(state.rpc, state.terms.network);
  const record = await readBatchRecord(
    state.options.paths,
    state.options.generationChannelId,
  );
  if (
    !record?.opening ||
    canonicalJson(record.terms) !== canonicalJson(state.terms) ||
    channelId !== record.channelId
  )
    return sessionFail(SESSION_CODES.UNVERIFIED);
  if (state.provenSettlement === openingKey(record))
    return SESSION_STATES.CLOSED;
  return SESSION_STATES.OPEN;
}
