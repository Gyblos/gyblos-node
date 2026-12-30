// Shared session accounting and lifecycle guards; no engine calls or payment broadcasts.
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { controlInteger } from '@gyblos/protocol/control-validation';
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
import { atomic, requestFor } from './batch-session-checks';
import { confirmedDeposit } from './batch-session-deposit';
import { repeatedQuestion } from './batch-session-questions';
import {
  makeRoom,
  requestLimitReached,
} from './batch-session-released-requests';
import type { BatchStore } from './batch-session-store';
import type { BatchRecord, BatchSellerOptions } from './batch-session-types';
import { windowJournalBytes } from './batch-session-window';
import {
  BATCH_BLOCK_STATE,
  BATCH_BUYER_CHECKPOINTS,
  BATCH_RENEWAL_STATE,
} from './constants';

export const UNCHANGED = Symbol();

export function initialRecord(
  terms: PaymentSessionTerms,
  now: number,
  maxInFlight = 1,
): BatchRecord {
  if (
    !Number.isSafeInteger(maxInFlight) ||
    maxInFlight < 1 ||
    maxInFlight > BATCH_SESSION_DEFAULTS.maxActiveRequests
  )
    sessionFail(SESSION_CODES.LIMIT);
  return {
    version: PAYMENT_SESSION.version,
    ...(maxInFlight > 1 ? { maxInFlight } : {}),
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
export function reserved(record: BatchRecord, confirmedOnly = false): bigint {
  if (record.state === SESSION_STATES.CLOSED || batchOpeningAbsent(record))
    return 0n;
  return Object.values(record.requests)
    .filter(
      (request) =>
        !request.accepted &&
        (!confirmedOnly || !!record.blocks?.[request.requestId]?.accepted),
    )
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

export function confirmsOtherHolds(
  record: BatchRecord,
  maxAtomic: string,
  counted: boolean,
  proof: SessionSnapshot,
) {
  if (
    proof.channelId !== record.channelId ||
    proof.state !== SESSION_STATES.OPEN ||
    proof.cumulativeAtomic !== record.cumulativeAtomic
  )
    return false;
  const reported = BigInt(proof.reservedAtomic);
  const remaining = reserved(record) - BigInt(maxAtomic);
  if (reported === remaining) return true;
  return !counted && reported < remaining && reported >= reserved(record, true);
}

export function snapshot(state: BatchRecord): SessionSnapshot {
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
export function planReservation(
  store: BatchStore,
  input: unknown,
  now: number,
  blocks = false,
  questionDigest?: string,
  release?: (state: BatchRecord) => void,
) {
  const request = requestFor(input);
  let fresh = true;
  const change = (state: BatchRecord): void | typeof UNCHANGED => {
    active(state, now);
    if (
      state.maxInFlight &&
      (state.blocks
        ? !blocks
        : blocks && Object.keys(state.requests).length > 0)
    )
      sessionFail(SESSION_CODES.BINDING);
    release?.(state);
    if (blocks && sameHold(state, request, questionDigest)) {
      fresh = false;
      return UNCHANGED;
    }
    if (repeatedQuestion(state, request)) sessionFail(SESSION_CODES.BINDING);
    if (requestLimitReached(state)) sessionFail(SESSION_CODES.LIMIT);
    makeRoom(state, request.requestId, store.awaited());
    const holds = Object.values(state.requests).filter(
      (previous) => !previous.accepted,
    );
    if (
      state.maxInFlight &&
      Object.values(state.blocks ?? {}).some((row) => row.pending)
    )
      sessionFail(SESSION_CODES.BUSY);
    if (
      holds.length >= (state.maxInFlight ?? 1) ||
      holds.some((row) => row.bill !== null)
    )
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
    if (
      state.maxInFlight &&
      windowJournalBytes(state) > BATCH_SESSION_DEFAULTS.stateBytes
    )
      sessionFail(SESSION_CODES.LIMIT);
  };
  return { change, grant: () => ({ request, fresh }) };
}

export function sameHold(
  state: BatchRecord,
  request: ReturnType<typeof requestFor>,
  questionDigest?: string,
) {
  const existing = state.requests[request.requestId];
  const block = state.blocks?.[request.requestId];
  return (
    state.maxInFlight &&
    existing &&
    !existing.accepted &&
    !existing.bill &&
    block &&
    !block.pending &&
    !block.accepted &&
    existing.requestDigest === request.requestDigest &&
    existing.maxAtomic === request.maxAtomic &&
    block.questionDigest === questionDigest
  );
}

export function checkSellerOptions(options: BatchSellerOptions) {
  controlInteger(options.idleMs ?? BATCH_SESSION_DEFAULTS.idleMs, 1);
  controlInteger(
    options.unusedIdleMs ?? BATCH_SESSION_DEFAULTS.unusedIdleMs,
    1,
  );
  controlInteger(options.pollMs ?? BATCH_SESSION_DEFAULTS.pollMs, 1);
  controlInteger(options.operationMs ?? BATCH_SESSION_DEFAULTS.operationMs, 1);
  controlInteger(
    options.openingConfirmMs ?? BATCH_SESSION_DEFAULTS.openingConfirmMs,
    0,
    BATCH_SESSION_DEFAULTS.maxOpeningConfirmMs,
  );
  atomic(
    options.minSettlementAtomic ?? BATCH_SESSION_DEFAULTS.minSettlementAtomic,
  );
}
