// Changes one original inference's rolling checkpoints; remaining authorization stays reserved until final ACK.
import { canonicalJson } from '@gyblos/protocol';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import {
  parseSessionBlockIntent,
  type SessionBlockIntent,
} from '@gyblos/protocol/session-blocks';

import { acceptRequest, active } from './batch-session-common';
import { confirmedDeposit } from './batch-session-deposit';
import { foldQuestions, questionCharge } from './batch-session-questions';
import type { BatchStore } from './batch-session-store';
import type { BatchRecord, BatchRequestBlocks } from './batch-session-types';
import { BATCH_QUESTION_STATE } from './constants';

export function intentFor(value: unknown): SessionBlockIntent {
  try {
    return parseSessionBlockIntent(value);
  } catch {
    return sessionFail(SESSION_CODES.INVALID);
  }
}
export function sameBlock(
  previous: SessionBlockIntent | null,
  next: SessionBlockIntent,
): boolean {
  return previous !== null && canonicalJson(previous) === canonicalJson(next);
}
export function progressFor(
  record: BatchRecord,
  intent: SessionBlockIntent,
): BatchRequestBlocks {
  const request = record.requests[intent.bill.requestId];
  const progress = record.blocks?.[intent.bill.requestId];
  if (
    !request ||
    !progress ||
    intent.bill.requestDigest !== request.requestDigest ||
    intent.bill.maxAtomic !== request.maxAtomic ||
    (!record.maxInFlight &&
      BigInt(intent.bill.cumulativeAtomic) !==
        BigInt(progress.baseAtomic) + BigInt(intent.bill.chargedAtomic))
  )
    return sessionFail(SESSION_CODES.BINDING);
  if (
    BigInt(intent.bill.chargedAtomic) > BigInt(request.maxAtomic) ||
    BigInt(intent.bill.cumulativeAtomic) > BigInt(confirmedDeposit(record))
  )
    return sessionFail(SESSION_CODES.LIMIT);
  return progress;
}
export function blockViews(read: () => BatchRecord) {
  return {
    blockProgress: (intent: SessionBlockIntent) =>
      structuredClone(progressFor(read(), intent)),
    signingBlock(intent: SessionBlockIntent) {
      const record = read();
      return structuredClone({
        progress: progressFor(record, intent),
        state: record.state,
        channelId: record.channelId,
        voucher: record.voucher,
      });
    },
    verifyingBlock(intent: SessionBlockIntent, now: number) {
      const record = read();
      active(record, now);
      return structuredClone({
        progress: progressFor(record, intent),
        channelId: record.channelId,
        channelConfig: record.opening?.channelConfig,
        maxInFlight: record.maxInFlight,
      });
    },
  };
}
export async function prepareBlock(
  store: BatchStore,
  intent: SessionBlockIntent,
  now: number,
) {
  const previous = store.blockProgress(intent);
  if (
    sameBlock(previous.accepted, intent) ||
    sameBlock(previous.pending?.intent ?? null, intent)
  )
    return;
  await store.updateBlock(intent.bill.requestId, (record) => {
    active(record, now);
    const progress = progressFor(record, intent);
    if (
      record.requests[intent.bill.requestId]?.accepted ||
      progress.pending ||
      progress.accepted?.terminal ||
      intent.index !== (progress.accepted ? progress.accepted.index + 1 : 0)
    )
      return sessionFail(SESSION_CODES.BINDING);
    const old = progress.accepted;
    if (record.maxInFlight) {
      if (Object.values(record.blocks ?? {}).some((row) => row.pending))
        sessionFail(SESSION_CODES.BUSY);
      const delta =
        BigInt(intent.bill.chargedAtomic) -
        BigInt(old?.bill.chargedAtomic ?? '0');
      if (
        BigInt(intent.bill.cumulativeAtomic) !==
        BigInt(record.cumulativeAtomic) + delta
      )
        sessionFail(SESSION_CODES.BINDING);
    }
    if (
      old &&
      (intent.usage.inputTokens !== old.usage.inputTokens ||
        intent.usage.outputTokens < old.usage.outputTokens ||
        BigInt(intent.bill.chargedAtomic) < BigInt(old.bill.chargedAtomic))
    )
      return sessionFail(SESSION_CODES.BINDING);
    progress.pending = { intent, voucher: null };
    record.lastActivity = now;
  });
}
function completeBlock(
  record: BatchRecord,
  request: BatchRecord['requests'][string],
  awaited: BatchStore['awaited'],
) {
  acceptRequest(record, request);
  if (!record.maxInFlight) return;
  delete record.requests[request.requestId];
  record.requests[request.requestId] = request;
  const { keepWhole, maxCharge } = BATCH_QUESTION_STATE;
  const finished = Object.values(record.requests).filter((row) => row.accepted);
  if (finished.length <= keepWhole) return;
  if (
    finished
      .slice(0, -keepWhole)
      .some((row) => questionCharge(record, row) > BigInt(maxCharge))
  )
    return;
  foldQuestions(record, record, keepWhole, awaited());
}
export function acknowledgeBlock(
  record: BatchRecord,
  intent: SessionBlockIntent,
  now: number,
  recovered: boolean,
  awaited: BatchStore['awaited'],
) {
  const progress = progressFor(record, intent);
  progress.accepted = intent;
  progress.pending = null;
  const request = record.requests[intent.bill.requestId]!;
  if (intent.terminal || (record.maxInFlight && recovered)) {
    request.bill = intent.bill;
    completeBlock(record, request, awaited);
  }
  record.lastActivity = now;
}

export async function stopAtPrefix(
  store: BatchStore,
  input: SessionBlockIntent,
) {
  const intent = intentFor(input);
  return store.update((record) => {
    const progress = progressFor(record, intent);
    if (
      !record.maxInFlight ||
      progress.pending ||
      intent.terminal ||
      !sameBlock(progress.accepted, intent)
    )
      return sessionFail(SESSION_CODES.BINDING);
    const request = record.requests[intent.bill.requestId]!;
    request.bill = intent.bill;
    completeBlock(record, request, store.awaited);
  });
}

export async function recoverWindow(store: BatchStore) {
  const initial = store.read();
  if (
    !initial.maxInFlight ||
    !initial.blocks ||
    initial.state !== SESSION_STATES.OPEN
  )
    return;
  const ready = Object.entries(initial.blocks).filter(
    ([id, block]) =>
      !initial.requests[id]?.accepted && block.accepted && !block.pending,
  );
  if (!ready.length) return;
  try {
    await store.update((record) => {
      for (const [id] of ready) {
        const request = record.requests[id]!;
        const block = record.blocks![id]!;
        if (!block.accepted || block.pending || block.accepted.terminal)
          return sessionFail(SESSION_CODES.BINDING);
        request.bill = block.accepted.bill;
        completeBlock(record, request, store.awaited);
      }
    });
  } catch (error) {
    await store.dispose();
    throw error;
  }
}
