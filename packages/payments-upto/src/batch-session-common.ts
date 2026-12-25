// Shared session accounting and lifecycle guards; no engine calls or payment broadcasts.
import {
  PAYMENT_SESSION,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type PaymentSessionTerms,
  type SessionSnapshot,
} from '@gyblos/protocol/payment-session';

import { blockCharge } from './batch-block-state';
import { batchOpeningAbsent } from './batch-opening-proof';
import { requestFor } from './batch-session-checks';
import { confirmedDeposit } from './batch-session-deposit';
import { requestLimitReached } from './batch-session-released-requests';
import type { BatchStore } from './batch-session-store';
import type { BatchRecord } from './batch-session-types';
import {
  BATCH_BLOCK_STATE,
  BATCH_BUYER_CHECKPOINTS,
  BATCH_RENEWAL_STATE,
} from './constants';

export function initialRecord(
  terms: PaymentSessionTerms,
  now: number,
): BatchRecord {
  return {
    version: PAYMENT_SESSION.version,
    terms,
    channelId: '',
    state: SESSION_STATES.OPENING,
    hints: null,
    salt: '0',
    opening: null,
    cumulativeAtomic: '0',
    voucher: null,
    requests: {},
    lastActivity: now,
    closing: null,
    settlement: null,
    pending: {},
  };
}
export function reserved(record: BatchRecord): bigint {
  if (record.state === SESSION_STATES.CLOSED || batchOpeningAbsent(record))
    return 0n;
  return Object.values(record.requests)
    .filter((request) => !request.accepted)
    .reduce((total, request) => {
      const progress = record.blocks?.[request.requestId];
      if (progress)
        return total + BigInt(request.maxAtomic) - blockCharge(progress);
      const signed =
        request.bill &&
        BigInt(request.bill.cumulativeAtomic) <=
          BigInt(record.cumulativeAtomic);
      return total + (signed ? 0n : BigInt(request.maxAtomic));
    }, 0n);
}

export function snapshot(store: BatchStore): SessionSnapshot {
  const state = store.read();
  return {
    expiresAt: state.terms.expiresAt,
    channelId: state.channelId,
    state: state.state,
    cumulativeAtomic: state.cumulativeAtomic,
    reservedAtomic: String(reserved(state)),
  };
}
export function active(record: BatchRecord, now: number) {
  if (
    batchOpeningAbsent(record) ||
    record.state !== SESSION_STATES.OPEN ||
    now >= record.terms.expiresAt
  )
    sessionFail(SESSION_CODES.CLOSED);
}
export function recordLandedOpening(store: BatchStore) {
  return store.update((state) => {
    delete state.pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT];
  });
}
export async function recordClosing(store: BatchStore) {
  const { state, requests } = store.read();
  if (
    state !== SESSION_STATES.OPEN ||
    Object.values(requests).some((request) => !request.accepted)
  )
    return;
  await store.update((next) => {
    next.state = SESSION_STATES.CLOSING;
    next.pending[BATCH_BUYER_CHECKPOINTS.CLOSE_SETTLED] = next.channelId;
  });
}
export function acceptRequest(
  record: BatchRecord,
  request: BatchRecord['requests'][string],
) {
  request.accepted = true;
  const { CLOSED_BY_OWNER } = BATCH_BUYER_CHECKPOINTS;
  if (record.pending[CLOSED_BY_OWNER] === request.requestId)
    delete record.pending[CLOSED_BY_OWNER];
}
export async function recordOwnerClose(store: BatchStore) {
  const { opening, state, cumulativeAtomic } = store.read();
  if (!opening || state === SESSION_STATES.CLOSED || cumulativeAtomic === '0')
    return;
  await store.update((next) => {
    next.pending[BATCH_BUYER_CHECKPOINTS.CLOSED_BY_OWNER] = next.channelId;
  });
}
export async function reserve(
  store: BatchStore,
  input: unknown,
  now: number,
  blocks = false,
  questionDigest?: string,
  release?: (state: BatchRecord) => void,
) {
  const request = requestFor(input);
  await store.update((state) => {
    active(state, now);
    release?.(state);
    const released = state.releasedRequests ?? {};
    if (
      Object.hasOwn(state.requests, request.requestId) ||
      Object.values(state.requests).some(
        (previous) => previous.requestDigest === request.requestDigest,
      ) ||
      Object.hasOwn(released, request.requestId) ||
      Object.values(released).some(
        (previous) => previous === request.requestDigest,
      )
    )
      sessionFail(SESSION_CODES.BINDING);
    if (requestLimitReached(state)) sessionFail(SESSION_CODES.LIMIT);
    // Stage one is sequential; reservations remain separate records for future concurrency.
    if (Object.values(state.requests).some((previous) => !previous.accepted))
      sessionFail(SESSION_CODES.BUSY);
    if (
      BigInt(state.cumulativeAtomic) +
        reserved(state) +
        BigInt(request.maxAtomic) >
      BigInt(confirmedDeposit(state))
    )
      sessionFail(SESSION_CODES.LIMIT);
    delete state.pending[BATCH_BUYER_CHECKPOINTS.DECLINED_REQUEST];
    delete state.pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT];
    if (state.pending[BATCH_BUYER_CHECKPOINTS.CLOSED_BY_OWNER])
      state.pending[BATCH_BUYER_CHECKPOINTS.CLOSED_BY_OWNER] =
        request.requestId;
    state.requests[request.requestId] = {
      ...request,
      bill: null,
      accepted: false,
    };
    if (blocks) {
      if (state.version !== BATCH_RENEWAL_STATE.version)
        state.version = BATCH_BLOCK_STATE.version;
      state.blocks ??= {};
      state.blocks[request.requestId] = {
        ...(questionDigest && { questionDigest }),
        baseAtomic: state.cumulativeAtomic,
        accepted: null,
        pending: null,
      };
    }
    state.lastActivity = now;
  });
}
