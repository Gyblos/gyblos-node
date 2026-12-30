import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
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
  point: { base: bigint; total: bigint } | undefined;
}
export interface NoQuestion {
  kind: typeof QUESTION.NONE;
}
export interface ForgottenQuestion {
  kind: typeof QUESTION.UNKNOWN;
}
export type FoundQuestion =
  HeldQuestion | FoldedQuestion | NoQuestion | ForgottenQuestion;

const { idBytes, chargeBytes, maxCharge } = BATCH_QUESTION_STATE;
const ROW_BYTES = idBytes + chargeBytes;
const OFFSET_BYTES = BigUint64Array.BYTES_PER_ELEMENT;
const POINT_BYTES = OFFSET_BYTES * 2;
const rowId = (requestId: string) =>
  requestId.slice(requestId.length - 2 * idBytes);

export const uncharged = (_found: NoQuestion): '0' => '0';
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
  const points = Buffer.from(folded.points ?? '', 'base64');
  let position = points.length;
  let cumulative = BigInt(folded.atomic);
  for (let at = rows.length - ROW_BYTES; at >= 0; at -= ROW_BYTES) {
    const charged = BigInt(rows.readUIntBE(at + idBytes, chargeBytes));
    position -= POINT_BYTES;
    yield {
      point:
        position < 0
          ? undefined
          : {
              base: points.readBigUInt64BE(position),
              total: points.readBigUInt64BE(position + OFFSET_BYTES),
            },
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

export function forgetQuestions(
  root: BatchRecord,
  ids: readonly string[],
  awaited: readonly string[] | undefined,
) {
  const needed = new Set(awaited?.map(rowId));
  if (awaited && !ids.some((id) => needed.has(rowId(id)))) return;
  root.archive = {
    spentAtomic: '0',
    questions: [],
    ...root.archive,
    unsure: true,
  };
}
export function clearDoubt(
  root: BatchRecord,
  requestId: string,
  awaited: readonly string[] | undefined,
) {
  if (awaited?.every((id) => id === requestId)) delete root.archive?.unsure;
}

export function recordedQuestion(
  record: Generation,
  requestId: string,
): HeldQuestion | FoldedQuestion | undefined {
  const request = Object.hasOwn(record.requests, requestId)
    ? record.requests[requestId]
    : undefined;
  if (request)
    return {
      kind: QUESTION.HELD,
      request,
      progress: record.blocks?.[requestId],
    };
  const row = findFolded(record, requestId);
  return (
    row && {
      kind: QUESTION.FOLDED,
      chargedAtomic: String(row.charged),
      point: record.maxInFlight
        ? row.point
        : { base: row.cumulative - row.charged, total: row.cumulative },
    }
  );
}
function forgottenAt({ folded, maxInFlight }: Generation, baseAtomic: string) {
  const rows = [...foldedQuestions(folded)];
  const oldest = rows.at(-1);
  return (
    !!folded &&
    !!oldest &&
    folded.count > rows.length &&
    (!!maxInFlight || BigInt(baseAtomic) < oldest.cumulative - oldest.charged)
  );
}
export function findQuestion(
  root: BatchRecord,
  requestId: string,
  generations: readonly Generation[] = [root, ...(root.history ?? [])],
  baseAtomic?: string,
): FoundQuestion {
  for (const record of generations) {
    const found = recordedQuestion(record, requestId);
    if (found) return found;
  }
  const refused = generations.some(
    (record) =>
      record.pending[BATCH_BUYER_CHECKPOINTS.DECLINED_REQUEST] === requestId ||
      Object.hasOwn(record.releasedRequests ?? {}, requestId),
  );
  const forgotten =
    !refused &&
    (root.archive?.unsure ||
      (baseAtomic !== undefined &&
        generations.some((record) => forgottenAt(record, baseAtomic))));
  return { kind: forgotten ? QUESTION.UNKNOWN : QUESTION.NONE };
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

function foldedPoints(record: Generation, folding: readonly Held[]) {
  if (!record.maxInFlight) return {};
  const added = Buffer.alloc(folding.length * POINT_BYTES);
  folding.forEach((request, index) => {
    const { bill } = request;
    if (!bill) return sessionFail();
    const total = BigInt(bill.cumulativeAtomic);
    const progress = record.blocks?.[request.requestId];
    const base = progress
      ? BigInt(progress.baseAtomic)
      : total - BigInt(bill.chargedAtomic);
    const offset = index * POINT_BYTES;
    added.writeBigUInt64BE(base, offset);
    added.writeBigUInt64BE(total, offset + OFFSET_BYTES);
  });
  const points = Buffer.concat([
    Buffer.from(record.folded?.points ?? '', 'base64'),
    added,
  ]);
  const extra = Math.max(
    0,
    points.length - BATCH_QUESTION_STATE.maxRows * POINT_BYTES,
  );
  return { points: points.toString('base64', extra) };
}

export function foldQuestions(
  root: BatchRecord,
  record: Generation,
  keep: number,
  awaited: readonly string[] | undefined,
) {
  const accepted = Object.values(record.requests).filter(
    (request) => request.accepted,
  );
  const folding = accepted.slice(0, Math.max(0, accepted.length - keep));
  if (!folding.length) return;
  const points = foldedPoints(record, folding);
  let atomic = BigInt(record.folded?.atomic ?? '0');
  const added = Buffer.alloc(folding.length * ROW_BYTES);
  folding.forEach((request, index) => {
    const charged = questionCharge(record, request);
    if (charged > BigInt(maxCharge)) sessionFail(SESSION_CODES.LIMIT);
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
    forgetQuestions(
      root,
      Array.from({ length: extra / ROW_BYTES }, (_, index) =>
        rows.toString('hex', index * ROW_BYTES, index * ROW_BYTES + idBytes),
      ),
      awaited,
    );
  record.folded = {
    count: (record.folded?.count ?? 0) + folding.length,
    atomic: String(atomic),
    rows: rows.toString('base64', extra),
    ...points,
  };
}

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
  const hasPoints =
    !!row.maxInFlight && Object.hasOwn(row.folded ?? {}, 'points');
  const value = controlObject(row.folded, [
    'count',
    'atomic',
    'rows',
    ...(hasPoints ? ['points'] : []),
  ]);
  const size = base64Bytes(value.rows).length;
  if (hasPoints) {
    const length = base64Bytes(value.points).length;
    if (
      !length ||
      length % POINT_BYTES ||
      length / POINT_BYTES > size / ROW_BYTES
    )
      sessionFail();
  }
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
    ...(hasPoints && { points: String(value.points) }),
  };
  const signed = BigInt(controlAtomic(row.cumulativeAtomic));
  for (const { charged, cumulative, point } of foldedQuestions(folded))
    if (
      charged > cumulative ||
      (point && (point.base + charged > point.total || point.total > signed))
    )
      sessionFail();
  return { folded };
}

const BASE64_CHARS = 4;
const BASE64_BYTES = 3;
const optionalBytes = (points: string) => JSON.stringify({ points }).length - 1;

export function requiredJournalBytes(record: BatchRecord) {
  let bytes = Buffer.byteLength(JSON.stringify(record));
  for (const { folded } of [...(record.history ?? []), record]) {
    if (folded?.points) bytes -= optionalBytes(folded.points);
  }
  return bytes;
}

export function serializeJournal(record: BatchRecord) {
  const text = JSON.stringify(record);
  let excess = Buffer.byteLength(text) - BATCH_SESSION_DEFAULTS.stateBytes;
  if (excess <= 0) return text;
  for (const { folded } of [...(record.history ?? []), record]) {
    if (!folded?.points) continue;
    const points = Buffer.from(folded.points, 'base64');
    const drop =
      Math.ceil(
        (Math.ceil(excess / BASE64_CHARS) * BASE64_BYTES) / POINT_BYTES,
      ) * POINT_BYTES;
    if (drop < points.length) {
      folded.points = points.toString('base64', drop);
      break;
    }
    excess -= optionalBytes(folded.points);
    delete folded.points;
    if (excess <= 0) break;
  }
  return JSON.stringify(record);
}
