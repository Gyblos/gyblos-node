import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  controlAtomic,
  controlHex,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';

import { blockCharge, settledWindowBlock } from './batch-block-state';
import { batchOpeningAbsent } from './batch-opening-proof';
import {
  foldedQuestions,
  foldQuestions,
  forgetQuestions,
  requiredJournalBytes,
} from './batch-session-questions';
import type {
  BatchArchive,
  BatchGeneration,
  BatchRecord,
} from './batch-session-types';
import { BATCH_QUESTION_STATE, BATCH_RENEWAL_STATE } from './constants';

type Generation = BatchRecord | BatchGeneration;

function archivedSpent(record: BatchRecord) {
  return BigInt(record.archive?.spentAtomic ?? '0');
}
export function renewalFull(record: BatchRecord, closingBytes = 0) {
  const unsettledRetired = (record.history ?? []).filter(
    (entry) => entry.retired && entry.settlement === null,
  ).length;
  return (
    (record.history?.length ?? 0) >= BATCH_RENEWAL_STATE.maxHistory ||
    requiredJournalBytes(record) +
      BATCH_RENEWAL_STATE.generationBytes +
      closingBytes +
      unsettledRetired * BATCH_RENEWAL_STATE.retiredWithdrawalBytes >
      BATCH_SESSION_DEFAULTS.stateBytes
  );
}
export function renewalLimitReached(record: BatchRecord) {
  const closing =
    record.state === SESSION_STATES.CLOSED
      ? 0
      : BATCH_RENEWAL_STATE.closingBytes;
  return (
    renewalFull(record, closing) &&
    renewalFull(
      closedCompacted(
        record,
        [],
        new Set(olderAbsences(record).map((entry) => entry.channelId)),
      ),
      closing,
    )
  );
}
function unfinishedParts(record: Generation) {
  const pending = Object.values(record.requests).filter(
    (request) => !request.accepted,
  );
  return pending.length === 1
    ? record.blocks?.[pending[0]!.requestId]
    : undefined;
}
export function cutQuestion(record: Generation) {
  const progress = unfinishedParts(record);
  return progress && blockCharge(progress) > 0n ? progress : undefined;
}
export function closedParts(record: Generation) {
  if (record.state !== SESSION_STATES.CLOSED || !record.settlement)
    return undefined;
  const settled = record.settlement.chargedAtomic;
  if (record.maxInFlight && record.blocks) {
    const last = settledWindowBlock(record, settled);
    if (!last && settled !== record.cumulativeAtomic) return undefined;
    const questions: string[] = [];
    let resolved = true;
    for (const [id, part] of Object.entries(record.blocks)) {
      if (record.requests[id]?.accepted) continue;
      if (part.questionDigest === undefined) {
        if (part.pending ? part.pending.voucher : part.accepted)
          resolved = false;
        continue;
      }
      const charge = last?.requestId === id ? last.charged : blockCharge(part);
      if (charge > 0n) questions.push(part.questionDigest);
    }
    return { questions, resolved };
  }
  const part = unfinishedParts(record);
  if (!part?.questionDigest) return undefined;
  const charged =
    blockCharge(part) > 0n && BigInt(settled) > BigInt(part.baseAtomic);
  return {
    questions: charged ? [part.questionDigest] : [],
    resolved:
      (charged &&
        settled === record.cumulativeAtomic &&
        record.voucher?.maxClaimableAmount === settled) ||
      (part.pending !== null &&
        settled === (part.accepted?.bill.cumulativeAtomic ?? part.baseAtomic)),
  };
}
export function priorBatchSpent(record: BatchRecord): bigint {
  return (record.history ?? []).reduce(
    (total, entry) =>
      total +
      BigInt(
        entry.settlement?.chargedAtomic ??
          (entry.retired ? entry.cumulativeAtomic : '0'),
      ),
    archivedSpent(record),
  );
}
export function watermarkBatchSpent(record: BatchRecord): bigint {
  return (record.history ?? []).reduce(
    (total, entry) =>
      total +
      BigInt(
        entry.retired
          ? entry.cumulativeAtomic
          : (entry.settlement?.chargedAtomic ?? '0'),
      ),
    archivedSpent(record),
  );
}

const closedForGood = (entry: BatchGeneration) =>
  !entry.retired &&
  entry.state === SESSION_STATES.CLOSED &&
  entry.settlement !== null;

function archiveGeneration(
  root: BatchRecord,
  entry: BatchGeneration,
  awaited: readonly string[] | undefined,
) {
  forgetQuestions(
    root,
    [
      ...Object.keys(entry.requests),
      ...Array.from(foldedQuestions(entry.folded), ({ id }) => id),
    ],
    awaited,
  );
  const { spentAtomic = '0', questions = [], ...archive } = root.archive ?? {};
  const cuts = closedParts(entry)?.questions ?? [];
  root.archive = {
    ...archive,
    spentAtomic: String(
      BigInt(spentAtomic) + BigInt(entry.settlement?.chargedAtomic ?? '0'),
    ),
    questions: [...questions, ...cuts].slice(
      -BATCH_QUESTION_STATE.maxInterrupted,
    ),
  };
}

export function olderAbsences(record: BatchRecord) {
  return (record.history ?? [])
    .filter((entry) => !entry.retired && !!batchOpeningAbsent(entry))
    .slice(0, -BATCH_RENEWAL_STATE.keepAbsent);
}

export function compactRecord(
  root: BatchRecord,
  keepWhole: number,
  keepClosed: number,
  awaited: readonly string[] | undefined,
  missing: ReadonlySet<string> = new Set(),
) {
  const spent = [priorBatchSpent(root), watermarkBatchSpent(root)].join();
  const history = root.history ?? [];
  const closed = history.filter(closedForGood);
  for (const entry of closed) foldQuestions(root, entry, 0, awaited);
  foldQuestions(root, root, keepWhole, awaited);
  const older = new Set([
    ...closed.slice(0, Math.max(0, closed.length - keepClosed)),
    ...olderAbsences(root).filter((entry) => missing.has(entry.channelId)),
  ]);
  for (const entry of older) archiveGeneration(root, entry, awaited);
  if (older.size) root.history = history.filter((entry) => !older.has(entry));
  if ([priorBatchSpent(root), watermarkBatchSpent(root)].join() !== spent)
    sessionFail(SESSION_CODES.UNAVAILABLE);
}

export function closedCompacted(
  record: BatchRecord,
  awaited: readonly string[] | undefined,
  missing?: ReadonlySet<string>,
) {
  const compacted = structuredClone(record);
  const keepClosed = BATCH_RENEWAL_STATE.keepClosed - 1;
  compactRecord(compacted, 0, keepClosed, awaited, missing);
  return compacted;
}

export function parseArchive(
  row: Record<string, unknown>,
): Pick<BatchRecord, 'archive'> {
  if (!Object.hasOwn(row, 'archive')) return {};
  const stored = row.archive;
  const unsure =
    !!stored && typeof stored === 'object' && Object.hasOwn(stored, 'unsure');
  const value = controlObject(stored, [
    'spentAtomic',
    'questions',
    ...(unsure ? ['unsure'] : []),
  ]);
  const { questions } = value;
  if (
    (unsure && value.unsure !== true) ||
    !Array.isArray(questions) ||
    questions.length > BATCH_QUESTION_STATE.maxInterrupted
  )
    return sessionFail();
  const archive: BatchArchive = {
    spentAtomic: controlAtomic(value.spentAtomic),
    questions: questions.map((digest: unknown) => controlHex(digest)),
    ...(unsure && { unsure: true as const }),
  };
  return { archive };
}
