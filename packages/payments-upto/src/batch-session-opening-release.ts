// Releases a seller opening whose deposit was never funded, so the seller never tries to close a channel
// that does not exist and the buyer can open again. Only this seller's fee payer completes the buyer's
// deposit, and the SDK records an attempt under the channel before it signs or sends.
import {
  getSignatureFromTransaction,
  getTransactionDecoder,
  isSignature,
} from '@solana/kit';

import { SESSION_STATES, sessionFail } from '@gyblos/protocol/payment-session';

import type { openingFor } from './batch-session-checks';
import { workCheckpoints } from './batch-session-history';
import { hasQuestions, recordedQuestion } from './batch-session-questions';
import type { BatchStore } from './batch-session-store';
import type { BatchRecord, SellerChannels } from './batch-session-types';
import { BATCH_BUYER_CHECKPOINTS, OPENING_RELEASE_FAILED } from './constants';

export type BatchOpening = ReturnType<typeof openingFor>;

// Deposit settlements still running for a session, including ones a timed-out wait left behind: waiting
// stops, the SDK does not, and it may yet send the deposit.
const settling = new WeakMap<BatchStore, number>();
function trackDepositSettlement<T>(store: BatchStore, settle: Promise<T>) {
  let finished = false;
  settling.set(store, (settling.get(store) ?? 0) + 1);
  const settlement = settle.finally(() => {
    finished = true;
    settling.set(store, (settling.get(store) ?? 1) - 1);
  });
  return { settlement, finished: () => finished };
}
export const depositSettlementsRunning = (store: BatchStore) =>
  (settling.get(store) ?? 0) > 0;

const DEPOSIT_KEY = 'batch:deposit:';
const WIRE_KEY = /^batch:transaction:.+:wire$/;
// The SDK stores a signed attempt as a `…:wire` transaction keyed by signature before it reserves the
// channel key and sends. With no key naming the channel, an attempt of this deposit was never sent or
// failed on chain (the SDK drops the channel key only then, or discards the wire itself), so its wire is
// no evidence of funds.
export function depositAttempts(
  pending: Record<string, string>,
  transaction: string,
) {
  const message = Buffer.from(
    getTransactionDecoder().decode(Buffer.from(transaction, 'base64'))
      .messageBytes,
  );
  return Object.entries(pending).flatMap(([key, wire]) => {
    if (!WIRE_KEY.test(key)) return [];
    try {
      const sent = getTransactionDecoder().decode(Buffer.from(wire, 'base64'));
      return message.equals(Buffer.from(sent.messageBytes)) ? [key] : [];
    } catch {
      return [];
    }
  });
}

// Any pending key naming the channel (deliberately wide, as the SDK's key format is internal): the SDK
// reserves it before sending and drops it only when the deposit failed on chain.
export const pendingNamesChannel = (
  pending: Record<string, string>,
  channelId: string,
) => Object.keys(pending).some((key) => key.includes(channelId));

// Call only when the chain never showed the channel and no settlement is still running. Any key naming
// the channel (deliberately wide, as the SDK's key format is internal) keeps everything. A release that
// cannot be written marks the opening failure, which stays the reported error.
async function releaseUnsentOpening(
  store: BatchStore,
  opening: BatchOpening,
  failure: unknown,
) {
  const channelId = opening.voucher!.channelId;
  try {
    await store.update((state) => {
      if (
        state.state !== SESSION_STATES.OPENING ||
        state.channelId !== channelId ||
        pendingNamesChannel(state.pending, channelId)
      )
        return;
      for (const key of depositAttempts(
        state.pending,
        opening.deposit.transaction,
      ))
        delete state.pending[key];
      emptyOpening(state);
    });
  } catch {
    try {
      if (
        failure &&
        typeof failure === 'object' &&
        Object.isExtensible(failure)
      )
        Object.defineProperty(failure, OPENING_RELEASE_FAILED, { value: true });
    } catch {
      /* The opening failure is still reported. */
    }
  }
}

function emptyOpening(state: BatchRecord) {
  state.opening = null;
  state.channelId = '';
  state.voucher = null;
  state.released = true;
}
export const unusedOpening = (record: BatchRecord) =>
  record.opening !== null &&
  record.state !== SESSION_STATES.CLOSED &&
  record.cumulativeAtomic === '0' &&
  Object.keys(record.requests).length === 0 &&
  Object.keys(record.releasedRequests ?? {}).length === 0 &&
  record.settlement === null;
export function sentDeposits(
  record: Pick<BatchRecord, 'channelId' | 'opening' | 'pending'>,
) {
  if (!record.opening) return [];
  const recorded = Object.entries(record.pending).flatMap(([key, value]) =>
    key.startsWith(DEPOSIT_KEY) &&
    key.includes(record.channelId) &&
    isSignature(value)
      ? [value]
      : [],
  );
  const wires = depositAttempts(
    record.pending,
    record.opening.deposit.transaction,
  ).map((key) =>
    getSignatureFromTransaction(
      getTransactionDecoder().decode(
        Buffer.from(record.pending[key]!, 'base64'),
      ),
    ),
  );
  return [...new Set([...wires, ...recorded])];
}
async function releaseEmptyPreparation(store: BatchStore) {
  const record = store.read();
  if (record.released || !emptyPreparation(record)) return;
  await store.update((state) => {
    state.released = true;
  });
}
export async function releaseNeverLanded(
  store: BatchStore,
  opening: Pick<BatchOpening, 'deposit'>,
) {
  const record = store.read();
  if (
    record.opening?.deposit.transaction !== opening.deposit.transaction ||
    !unusedOpening(record) ||
    depositSettlementsRunning(store)
  )
    return false;
  await store.update((state) => {
    state.state = SESSION_STATES.OPENING;
    state.closing = null;
    state.pending = {};
    emptyOpening(state);
  });
  return true;
}

export interface OpeningLease {
  depositProven(value?: boolean): boolean;
  settle<T>(attempt: Promise<T>): Promise<T>;
  release(failure: unknown): Promise<void>;
  ended: Promise<void>;
  end(): void;
}

function openingLease(store: BatchStore, opening: BatchOpening): OpeningLease {
  let proven = false;
  let finished = () => true;
  let decided = false;
  let settlement: Promise<unknown> | undefined;
  let resolve = () => {};
  const ended = new Promise<void>((done) => {
    resolve = done;
  });
  return {
    ended,
    end: () => void Promise.allSettled([settlement]).then(resolve),
    depositProven(value) {
      if (value) proven = true;
      return proven;
    },
    settle(attempt) {
      const tracked = trackDepositSettlement(store, attempt);
      finished = tracked.finished;
      settlement = tracked.settlement;
      return tracked.settlement;
    },
    async release(failure) {
      if (decided) return;
      decided = true;
      if (proven || !finished() || depositSettlementsRunning(store)) return;
      await releaseUnsentOpening(store, opening, failure);
    },
  };
}
export async function withOpeningLease<T>(
  store: BatchStore,
  opening: BatchOpening,
  send: (lease: OpeningLease) => Promise<T>,
  channels?: SellerChannels,
) {
  const lease = openingLease(store, opening);
  const { channelId } = opening.voucher!;
  const write = () =>
    store.update((state) => {
      state.opening = opening;
      state.channelId = channelId;
      state.voucher = opening.voucher!;
      clearReleased(state);
    });
  if (channels)
    await channels.claim(channelId, write).catch(async (error: unknown) => {
      await releaseEmptyPreparation(store);
      throw error;
    });
  else await write();
  try {
    return await send(lease);
  } catch (error) {
    await lease.release(error);
    throw error;
  } finally {
    lease.end();
  }
}

function releasedFor(value: unknown): true {
  if (value !== true) return sessionFail();
  return true;
}
export function emptyPreparation(record: BatchRecord) {
  return (
    record.state === SESSION_STATES.OPENING &&
    record.channelId === '' &&
    record.opening === null &&
    record.voucher === null &&
    record.cumulativeAtomic === '0' &&
    !hasQuestions(record) &&
    Object.keys(record.releasedRequests ?? {}).length === 0 &&
    Object.keys(record.pending).every(
      (key) =>
        key === BATCH_BUYER_CHECKPOINTS.OPENING_TRANSACTION ||
        key === BATCH_BUYER_CHECKPOINTS.OPENING_VOUCHER,
    ) &&
    record.closing === null &&
    record.settlement === null
  );
}
// The stored record's optional `released` key and its parsed value.
export const releasedKey = (value: unknown) =>
  !!value && typeof value === 'object' && Object.hasOwn(value, 'released')
    ? ['released']
    : [];
export const releasedField = (row: Record<string, unknown>) =>
  Object.hasOwn(row, 'released') ? { released: releasedFor(row.released) } : {};
function clearReleased(state: BatchRecord) {
  delete state.released;
}
// A released session created again for an opening takes its slot back before the opening is stored, so
// capacity never admits another buyer in between. A failed write closes the store it was opened on.
export async function reserveReleasedSlot(
  store: BatchStore,
  reclaim?: boolean,
) {
  if (!reclaim || !store.read().released) return store;
  try {
    await store.update(clearReleased);
  } catch (error) {
    await store.dispose();
    throw error;
  }
  return store;
}

const CLOSING_CHECKPOINTS: ReadonlySet<string> = new Set([
  BATCH_BUYER_CHECKPOINTS.CLOSE_SETTLED,
  BATCH_BUYER_CHECKPOINTS.WITHDRAWAL,
  BATCH_BUYER_CHECKPOINTS.WITHDRAWAL_INTENT,
]);
export function neverRecorded(record: BatchRecord, requestId: string | null) {
  if (requestId === null || recordedQuestion(record, requestId)) return false;
  const closing = record.state === SESSION_STATES.CLOSING;
  const expected = workCheckpoints(record).every(
    (key) =>
      key === BATCH_BUYER_CHECKPOINTS.OPENING_SENT ||
      (key === BATCH_BUYER_CHECKPOINTS.DECLINED_REQUEST &&
        record.pending[key] !== requestId) ||
      (closing && CLOSING_CHECKPOINTS.has(key)),
  );
  return (
    expected &&
    (emptyPreparation(record) ||
      ((closing || record.state === SESSION_STATES.OPEN) &&
        Object.values(record.requests).every((request) => request.accepted)))
  );
}
