import {
  controlAtomic,
  controlObject,
} from '@gyblos/protocol/control-validation';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import { blockCharge } from './batch-block-state';
import type {
  BatchGeneration,
  BatchRecord,
  BatchRequestBlocks,
  FoldedQuestions,
} from './batch-session-types';
import { BATCH_BUYER_CHECKPOINTS, BATCH_QUESTION_STATE } from './constants';

export const QUESTION = {
  HELD: 'held',
  FOLDED: 'folded',
  UNKNOWN: 'unknown',
  NONE: 'none',
} as const;
type Generation = BatchRecord | BatchGeneration;
type Held = Generation['requests'][string];
export interface HeldQuestion {
  kind: typeof QUESTION.HELD;
  request: Held;
  progress: BatchRequestBlocks | undefined;
}
export interface FoldedQuestion {
  kind: typeof QUESTION.FOLDED;
  chargedAtomic: string;
  cumulativeAtomic: string;
}
export interface NoQuestion {
  kind: typeof QUESTION.NONE;
}
export type FoundQuestion =
  | HeldQuestion
  | FoldedQuestion
  | NoQuestion
  | { kind: typeof QUESTION.UNKNOWN };

const { idBytes, chargeBytes, seenBytes, seenMarks } = BATCH_QUESTION_STATE;
const ROW_BYTES = idBytes + chargeBytes;
const MAX_CHARGE = 2 ** (8 * chargeBytes) - 1;
const HALF_ID = 2 ** (4 * idBytes);
const rowId = (requestId: string) => requestId.slice(-2 * idBytes);

export const uncharged = (_found: NoQuestion) => '0';
export const hasQuestions = (record: Generation) =>
  record.folded !== undefined || Object.keys(record.requests).length > 0;

export function questionCharge(
  record: Pick<Generation, 'blocks'>,
  request: Held,
) {
  const progress = record.blocks?.[request.requestId];
  return progress
    ? blockCharge(progress)
    : BigInt(request.bill?.chargedAtomic ?? '0');
}

export function* foldedQuestions(folded: FoldedQuestions | undefined) {
  if (!folded) return;
  const rows = Buffer.from(folded.rows, 'base64');
  let cumulative = BigInt(folded.atomic);
  for (let at = rows.length - ROW_BYTES; at >= 0; at -= ROW_BYTES) {
    const charged = BigInt(rows.readUIntBE(at + idBytes, chargeBytes));
    yield {
      id: rows.toString('hex', at, at + idBytes),
      charged,
      cumulative,
    };
    cumulative -= charged;
  }
}

function findFolded(record: Generation, requestId: string) {
  for (const row of foldedQuestions(record.folded))
    if (row.id === rowId(requestId)) return row;
  return undefined;
}

function seenMarksOf(id: string) {
  const value = Number.parseInt(id, 16);
  const step = Math.floor(value / HALF_ID) | 1;
  return Array.from(
    { length: seenMarks },
    (_, index) => ((value % HALF_ID) + index * step) % (8 * seenBytes),
  );
}
function maybeSeen(root: BatchRecord, requestId: string) {
  if (!root.archive) return false;
  const seen = Buffer.from(root.archive.seen, 'base64');
  return seenMarksOf(rowId(requestId)).every(
    (mark) => (seen[mark >> 3]! & (1 << (mark & 7))) !== 0,
  );
}
export function rememberQuestions(root: BatchRecord, ids: readonly string[]) {
  const seen = root.archive
    ? Buffer.from(root.archive.seen, 'base64')
    : Buffer.alloc(seenBytes);
  for (const id of ids)
    for (const mark of seenMarksOf(rowId(id)))
      seen[mark >> 3]! |= 1 << (mark & 7);
  root.archive = {
    spentAtomic: '0',
    questions: [],
    ...root.archive,
    seen: seen.toString('base64'),
  };
}

export function findQuestion(
  root: BatchRecord,
  requestId: string,
  generations: readonly Generation[] = [root, ...(root.history ?? [])],
): FoundQuestion {
  for (const record of generations) {
    const request = Object.hasOwn(record.requests, requestId)
      ? record.requests[requestId]
      : undefined;
    if (request)
      return {
        kind: QUESTION.HELD,
        request,
        progress: record.blocks?.[requestId],
      };
    if (
      record.pending[BATCH_BUYER_CHECKPOINTS.DECLINED_REQUEST] === requestId ||
      Object.hasOwn(record.releasedRequests ?? {}, requestId)
    )
      return { kind: QUESTION.NONE };
    const row = findFolded(record, requestId);
    if (row)
      return {
        kind: QUESTION.FOLDED,
        chargedAtomic: String(row.charged),
        cumulativeAtomic: String(row.cumulative),
      };
  }
  return {
    kind: maybeSeen(root, requestId) ? QUESTION.UNKNOWN : QUESTION.NONE,
  };
}

export function repeatedQuestion(
  record: BatchRecord,
  { requestId, requestDigest }: { requestId: string; requestDigest: string },
) {
  const released = record.releasedRequests ?? {};
  return (
    Object.hasOwn(record.requests, requestId) ||
    Object.hasOwn(released, requestId) ||
    Object.values(record.requests).some(
      (previous) => previous.requestDigest === requestDigest,
    ) ||
    Object.values(released).includes(requestDigest) ||
    findFolded(record, requestId) !== undefined
  );
}

export function foldQuestions(
  root: BatchRecord,
  record: Generation,
  keep: number,
) {
  const accepted = Object.values(record.requests).filter(
    (request) => request.accepted,
  );
  const folding = accepted.slice(0, Math.max(0, accepted.length - keep));
  if (!folding.length) return;
  let atomic = BigInt(record.folded?.atomic ?? '0');
  const added = Buffer.alloc(folding.length * ROW_BYTES);
  folding.forEach((request, index) => {
    const charged = questionCharge(record, request);
    if (charged > BigInt(MAX_CHARGE)) sessionFail(SESSION_CODES.LIMIT);
    const at = index * ROW_BYTES;
    added.write(rowId(request.requestId), at, 'hex');
    added.writeUIntBE(Number(charged), at + idBytes, chargeBytes);
    atomic += charged;
    delete record.requests[request.requestId];
    if (record.blocks) delete record.blocks[request.requestId];
  });
  const rows = Buffer.concat([
    Buffer.from(record.folded?.rows ?? '', 'base64'),
    added,
  ]);
  const extra = Math.max(
    0,
    rows.length - BATCH_QUESTION_STATE.maxRows * ROW_BYTES,
  );
  if (extra)
    rememberQuestions(
      root,
      Array.from({ length: extra / ROW_BYTES }, (_, index) =>
        rows.toString('hex', index * ROW_BYTES, index * ROW_BYTES + idBytes),
      ),
    );
  record.folded = {
    count: (record.folded?.count ?? 0) + folding.length,
    atomic: String(atomic),
    rows: rows.toString('base64', extra),
  };
}

export const foldedKeys = (value: unknown) =>
  ['folded', 'archive'].filter(
    (key) => !!value && typeof value === 'object' && Object.hasOwn(value, key),
  );
function base64Bytes(value: unknown) {
  if (typeof value !== 'string') return sessionFail();
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) sessionFail();
  return bytes;
}
export function foldedField(
  row: Record<string, unknown>,
): Pick<BatchRecord, 'folded'> {
  if (!Object.hasOwn(row, 'folded')) return {};
  const value = controlObject(row.folded, ['count', 'atomic', 'rows']);
  const size = base64Bytes(value.rows).length;
  const { count } = value;
  if (
    size % ROW_BYTES ||
    size > BATCH_QUESTION_STATE.maxRows * ROW_BYTES ||
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count < size / ROW_BYTES
  )
    return sessionFail();
  const folded = {
    count,
    atomic: controlAtomic(value.atomic),
    rows: String(value.rows),
  };
  for (const { charged, cumulative } of foldedQuestions(folded))
    if (charged > cumulative) sessionFail();
  return { folded };
}
export function parseSeen(value: unknown) {
  if (base64Bytes(value).length !== seenBytes) sessionFail();
  return String(value);
}
