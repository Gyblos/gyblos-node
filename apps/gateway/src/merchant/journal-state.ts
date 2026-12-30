import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';

import {
  ENGINE_DONE_REASONS,
  PUBLIC_RECORD_LIMITS,
  type EngineDoneReason,
} from '@gyblos/protocol/constants';
import {
  controlAtomic,
  controlInteger,
} from '@gyblos/protocol/control-validation';
import { TOOL_CALLS_DONE } from '@gyblos/protocol/tools';

import { LIMITS, PROVIDERS } from '../constants';
import { selectModel } from '../contract';
import {
  batchRequest,
  parseBatch,
  verifiedInvoice,
  type BatchCharge,
  type BatchManifest,
} from './batch-manifest';
import { JOURNAL_PHASE as PHASE, type JournalPhase } from './journal-constants';
import { invalid } from './journal-store';

type Reason = EngineDoneReason | typeof TOOL_CALLS_DONE;
export interface InvoiceLine extends BatchCharge {
  model?: string;
  finishReason?: Reason;
  input: number;
  cachedInputTokens?: number;
  output: number;
}
export interface JournalResult extends InvoiceLine {
  unsent: boolean;
}
export interface JournalEntry extends BatchManifest {
  batchId: string;
  started: string[];
  results: JournalResult[];
  phase: JournalPhase;
  cumulativeAtomic: string | null;
}
type Row = Record<string, SQLOutputValue>;
function validReason(value: unknown): value is Reason {
  return (
    value === ENGINE_DONE_REASONS.STOP ||
    value === ENGINE_DONE_REASONS.LENGTH ||
    value === TOOL_CALLS_DONE
  );
}
function metadata(model: unknown, reason: unknown) {
  if (
    typeof model !== 'string' ||
    model.length > LIMITS.modelLen ||
    selectModel(model).provider !== PROVIDERS.GYBLOS ||
    !validReason(reason)
  )
    return invalid();
  return { model, finishReason: reason };
}
export function validateResult(value: JournalResult, maximum: unknown) {
  if (typeof value.unsent !== 'boolean') invalid();
  if (value.unsent) {
    if (value.model !== undefined || value.finishReason !== undefined)
      invalid();
  } else metadata(value.model, value.finishReason);
  controlInteger(value.input, 0, PUBLIC_RECORD_LIMITS.maxContextTokens);
  controlInteger(value.output, 0, PUBLIC_RECORD_LIMITS.maxContextTokens);
  if (
    BigInt(controlAtomic(value.chargedAtomic)) > BigInt(controlAtomic(maximum))
  )
    invalid();
  if (
    value.unsent &&
    (value.input !== 0 || value.output !== 0 || value.chargedAtomic !== '0')
  )
    invalid();
}
export function journalManifest({
  channelId,
  baseAtomic,
  lines,
}: JournalEntry): BatchManifest {
  return { channelId, baseAtomic, lines };
}
export function journalCharges(entry: JournalEntry): BatchCharge[] {
  if (entry.lines.length !== entry.results.length) invalid();
  return entry.results.map(({ requestId, chargedAtomic }) => ({
    requestId,
    chargedAtomic,
  }));
}
export function cumulative(entry: JournalEntry) {
  return verifiedInvoice(journalManifest(entry), journalCharges(entry)).bill
    .cumulativeAtomic;
}
function result(row: Row) {
  const {
    request: requestId,
    input,
    output,
    charge: chargedAtomic,
    unsent,
  } = row;
  if (unsent !== 0 && (row.model !== null || row.reason !== null)) invalid();
  if (unsent === null) {
    if (input !== null || output !== null || chargedAtomic !== null) invalid();
    return;
  }
  if (
    typeof requestId !== 'string' ||
    typeof input !== 'number' ||
    typeof output !== 'number' ||
    typeof chargedAtomic !== 'string' ||
    (unsent !== 0 && unsent !== 1) ||
    (!unsent && row.started !== 1)
  )
    invalid();
  const value = {
    requestId,
    input,
    ...(typeof row.cached_input === 'number' && {
      cachedInputTokens: row.cached_input,
    }),
    output,
    chargedAtomic,
    unsent: unsent === 1,
    ...(unsent === 0 && metadata(row.model, row.reason)),
  };
  validateResult(value, row.maximum);
  return value;
}
function validate(entry: JournalEntry) {
  const { phase, lines, started, results, cumulativeAtomic } = entry;
  if (phase === PHASE.DECLINED) {
    if (
      started.length ||
      cumulativeAtomic !== null ||
      results.some((row) => !row.unsent)
    )
      invalid();
    return entry;
  }
  if (phase === PHASE.INTENT && (started.length || results.length)) invalid();
  if (
    (phase === PHASE.READY ||
      phase === PHASE.APPROVED ||
      phase === PHASE.ACKNOWLEDGED) !==
    (results.length === lines.length)
  )
    invalid();
  if (phase === PHASE.APPROVED || phase === PHASE.ACKNOWLEDGED) {
    if (cumulativeAtomic !== cumulative(entry)) invalid();
  } else if (cumulativeAtomic !== null) invalid();
  return entry;
}
export function readEntry(
  db: DatabaseSync,
  row: Row | undefined,
): JournalEntry | undefined {
  if (!row) return;
  const phase = Object.values(PHASE).find((item) => item === row.phase);
  const batchId = row.batch;
  if (!phase || typeof batchId !== 'string') return invalid();
  const rows = db
    .prepare(
      `SELECT request,digest,maximum,started,unsent,input,output,charge,model,reason,
       CASE WHEN unsent=0 AND typeof(cached_input)='integer' AND cached_input BETWEEN 0 AND input
         THEN cached_input END AS cached_input
       FROM lines WHERE batch=? ORDER BY request`,
    )
    .all(batchId);
  const manifest = parseBatch({
    channelId: row.channel,
    baseAtomic: row.base,
    lines: rows.map((line) => ({
      requestId: line.request,
      requestDigest: line.digest,
      maxAtomic: line.maximum,
    })),
  });
  if (batchRequest(manifest).requestId !== batchId) invalid();
  const started: string[] = [];
  const results: JournalResult[] = [];
  for (const line of rows) {
    if (
      typeof line.request !== 'string' ||
      (line.started !== 0 && line.started !== 1)
    )
      invalid();
    if (line.started === 1) started.push(line.request);
    const value = result(line);
    if (value) results.push(value);
  }
  return validate({
    ...manifest,
    phase,
    batchId,
    started,
    results,
    cumulativeAtomic:
      row.cumulative === null ? null : controlAtomic(row.cumulative),
  });
}
