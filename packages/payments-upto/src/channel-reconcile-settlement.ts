import { canonicalJson } from '@gyblos/protocol';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';

import { atomic } from './batch-session-checks';
import type { BatchStore } from './batch-session-store';
import type { BatchRecord } from './batch-session-types';
import type { context } from './channel-reconcile-evidence-observer';
import { openingProofKey } from './channel-reconcile-evidence-reuse';
import { BATCH_BUYER_CHECKPOINTS } from './constants';

type Current = Awaited<ReturnType<typeof context>>;

const histories = new WeakMap<
  SessionSettlement,
  { opening: string; terms: string; signal: AbortSignal }
>();

export function settlementProof(
  { record, signal }: Current,
  settlement: SessionSettlement,
) {
  histories.set(settlement, {
    opening: openingProofKey(record),
    terms: canonicalJson(record.terms),
    signal,
  });
  return Object.freeze(settlement);
}

export function checkClosedSettlement(
  proof: SessionSettlement,
  record: BatchRecord,
) {
  const history = histories.get(proof);
  if (
    !history ||
    history.signal.aborted ||
    history.opening !== openingProofKey(record) ||
    history.terms !== canonicalJson(record.terms)
  )
    sessionFail(SESSION_CODES.UNVERIFIED);
}

export async function acceptClosedSettlement(
  store: BatchStore,
  proof: SessionSettlement,
  bySeller: boolean,
) {
  const current = store.read();
  const signed = BigInt(current.cumulativeAtomic);
  const beyond = BigInt(atomic(proof.chargedAtomic)) > signed;
  if (proof.channelId !== current.channelId || (beyond && !bySeller))
    return sessionFail(SESSION_CODES.UNVERIFIED);
  checkClosedSettlement(proof, current);
  const { unproven, ...settlement } = proof;
  if (unproven && bySeller) settlement.chargedAtomic = '0';
  await store.update((state) => {
    state.settlement = settlement;
    state.state = SESSION_STATES.CLOSED;
    delete state.pending[BATCH_BUYER_CHECKPOINTS.CLOSE_SETTLED];
  });
  return settlement;
}
