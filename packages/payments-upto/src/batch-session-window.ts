import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';
import { controlInteger } from '@gyblos/protocol/control-validation';
import {
  PAYMENT_SESSION,
  SESSION_CODES,
  sessionFail,
  type SessionBill,
} from '@gyblos/protocol/payment-session';
import {
  SESSION_BLOCKS,
  type SessionBlockIntent,
} from '@gyblos/protocol/session-blocks';

import { confirmedDeposit } from './batch-session-deposit';
import { requiredJournalBytes } from './batch-session-questions';
import type { BatchRecord } from './batch-session-types';
import { BATCH_QUESTION_STATE, BATCH_RENEWAL_STATE } from './constants';

function rowLimit(width = 1) {
  if (width === 1) return BATCH_SESSION_DEFAULTS.maxRequests;
  return Math.max(
    BATCH_SESSION_DEFAULTS.maxRequests,
    width + BATCH_QUESTION_STATE.keepWhole + BATCH_QUESTION_STATE.keepReleased,
  );
}
export function windowField(row: Record<string, unknown>) {
  const window = Object.hasOwn(row, 'maxInFlight')
    ? {
        maxInFlight: controlInteger(
          row.maxInFlight,
          2,
          BATCH_SESSION_DEFAULTS.maxActiveRequests,
        ),
      }
    : {};
  return { window, limit: rowLimit(window.maxInFlight) };
}

export function interruptedHolds(record: BatchRecord) {
  const ids = new Set(
    Object.values(record.requests)
      .filter((row) => !row.accepted)
      .map((row) => row.requestId),
  );
  return (current: BatchRecord) => {
    if (
      current.maxInFlight &&
      Object.values(current.requests).some(
        (row) => !row.accepted && ids.has(row.requestId),
      )
    )
      sessionFail(SESSION_CODES.BUSY);
  };
}

export function requireIdleWriter(record: BatchRecord, repeat?: string) {
  if (
    record.maxInFlight &&
    Object.values(record.requests).some(
      (row) => !row.accepted && row.bill && row.requestId !== repeat,
    )
  )
    sessionFail(SESSION_CODES.BUSY);
}

const longestDigest = '0'.repeat(2 * PAYMENT_SESSION.digestBytes);
const largestBill: SessionBill = {
  requestId: '0'.repeat(2 * PAYMENT_SESSION.requestIdBytes),
  requestDigest: longestDigest,
  maxAtomic: PUBLIC_RECORD_LIMITS.maxAtomic,
  chargedAtomic: PUBLIC_RECORD_LIMITS.maxAtomic,
  cumulativeAtomic: PUBLIC_RECORD_LIMITS.maxAtomic,
};
const largestIntent: SessionBlockIntent = {
  index: SESSION_BLOCKS.maxBlocks - 1,
  digest: longestDigest,
  usage: {
    inputTokens: PUBLIC_RECORD_LIMITS.maxContextTokens,
    outputTokens: BATCH_CHANNEL.maxOutputTokens,
  },
  bill: largestBill,
  terminal: false,
};
const intentBytes = JSON.stringify(largestIntent).length;
const billGrowth =
  JSON.stringify(largestBill).length - JSON.stringify(null).length;

export function windowJournalBytes(record: BatchRecord) {
  let bytes = requiredJournalBytes(record);
  let active = 0;
  for (const row of Object.values(record.requests)) {
    if (row.accepted) continue;
    active++;
    if (!record.blocks) continue;
    const progress = record.blocks[row.requestId];
    if (!progress) return sessionFail(SESSION_CODES.BINDING);
    bytes += intentBytes - JSON.stringify(progress.accepted).length;
  }
  const { keepWhole, maxCharge } = BATCH_QUESTION_STATE;
  const terminals =
    !record.blocks || BigInt(confirmedDeposit(record)) > BigInt(maxCharge)
      ? active
      : Math.min(active, keepWhole);
  return bytes + terminals * billGrowth + BATCH_RENEWAL_STATE.closingBytes;
}
