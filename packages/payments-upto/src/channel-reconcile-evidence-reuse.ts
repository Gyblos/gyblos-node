import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

import { canonicalJson } from '@gyblos/protocol';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';

import { readBatchRecord } from './batch-session-state';
import type { BatchRecord } from './batch-session-types';
import { beforeAbort, readTogether } from './buyer-observation-rpc';
import type {
  channel,
  ObserverState,
} from './channel-reconcile-evidence-observer';
import {
  evidenceReader,
  type EvidenceReader,
} from './channel-reconcile-evidence-reader';
import { verifyPaymentNetwork } from './seller-network';

export function openingProofKey(record: BatchRecord) {
  return record.channelId + '\0' + canonicalJson(record.opening);
}

export async function verifiedOpeningRecord(
  state: ObserverState,
  reader: EvidenceReader,
) {
  const { sdk, signal, history } = reader;
  const record = await localOpeningRecord(state);
  const [, tip] = await readTogether(
    verifyPaymentNetwork(sdk, state.terms.network, signal),
    beforeAbort(signal, () => history.tip()),
  );
  return { record, tip };
}

export async function localOpeningRecord(state: ObserverState) {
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
  const record = await localOpeningRecord(state);
  if (record.state !== SESSION_STATES.OPEN || channelId !== record.channelId)
    return sessionFail(SESSION_CODES.UNVERIFIED);
  if (state.provenSettlement === openingProofKey(record))
    return SESSION_STATES.CLOSED;
  return SESSION_STATES.OPEN;
}

export async function unchangedStatus(
  state: ObserverState,
  channelId: string,
  signal: AbortSignal,
  read: typeof channel,
) {
  const record = await localOpeningRecord(state);
  const key = openingProofKey(record);
  if (
    record.state !== SESSION_STATES.OPEN ||
    channelId !== record.channelId ||
    state.provenSettlement === key ||
    state.advanced === key
  )
    return undefined;
  const reader = evidenceReader(state.rpc, signal);
  let slot: bigint | undefined;
  const found = await read(state, {
    record,
    reader: {
      ...reader,
      async account(...args) {
        const response = await reader.account(...args);
        slot = response.context.slot;
        return response;
      },
    },
  });
  return untouchedChannel(found) && typeof slot === 'bigint' ? slot : undefined;
}
export function holdsFunds(status: number | undefined) {
  return (
    status !== undefined && status !== UPTO_CHANNEL_ACCOUNT.statuses.DISTRIBUTED
  );
}
export function untouchedChannel(
  found: { status: number; settlement: { settled: bigint } } | undefined,
) {
  return (
    found?.status === UPTO_CHANNEL_ACCOUNT.statuses.OPEN &&
    found.settlement.settled === 0n
  );
}
