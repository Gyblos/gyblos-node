import type { DatabaseSync } from 'node:sqlite';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  controlAddress,
  controlAtomic,
  controlHex,
} from '@gyblos/protocol/control-validation';
import {
  PAYMENT_SESSION,
  SESSION_CODES,
  sessionFail,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';

import { uuid } from '../wire';
import { MERCHANT_BATCH } from './batch-constants';
import { batchRequest, parseBatch, type BatchManifest } from './batch-manifest';
import { JOURNAL_PHASE as PHASE, type JournalPhase } from './journal-constants';
import { writeQueue } from './journal-queue';
import {
  cumulative,
  readEntry,
  validateResult,
  type InvoiceLine,
  type JournalResult,
} from './journal-state';
import {
  atomic,
  closeStore,
  invalid,
  openStore,
  type JournalSettings,
} from './journal-store';

export { JOURNAL_PHASE, type JournalPhase } from './journal-constants';
export {
  journalManifest,
  journalCharges,
  type JournalEntry,
  type JournalResult,
} from './journal-state';
export type { JournalSettings } from './journal-store';

function byId(db: DatabaseSync, batchId: string) {
  controlHex(batchId, PAYMENT_SESSION.requestIdBytes);
  return readEntry(
    db,
    db.prepare('SELECT * FROM batches WHERE batch=?').get(batchId),
  );
}
function active(db: DatabaseSync, channelId: string) {
  controlAddress(channelId);
  return readEntry(
    db,
    db
      .prepare('SELECT * FROM batches WHERE channel=? AND phase NOT IN (?,?)')
      .get(channelId, PHASE.ACKNOWLEDGED, PHASE.DECLINED),
  );
}
function create(
  db: DatabaseSync,
  intent: BatchManifest & { batchId?: string },
) {
  const manifest = parseBatch({
    channelId: intent.channelId,
    baseAtomic: intent.baseAtomic,
    lines: intent.lines,
  });
  const { channelId, baseAtomic, lines } = manifest;
  const batchId = batchRequest(manifest).requestId;
  if (intent.batchId !== undefined && intent.batchId !== batchId) invalid();
  if (byId(db, batchId)) return false;
  if (active(db, channelId)) return sessionFail(SESSION_CODES.BUSY);
  const previous = readEntry(
    db,
    db
      .prepare(
        'SELECT * FROM batches WHERE channel=? AND phase=? ORDER BY sequence DESC LIMIT 1',
      )
      .get(channelId, PHASE.ACKNOWLEDGED),
  );
  if (previous && previous.cumulativeAtomic !== baseAtomic) invalid();
  const latest = db
    .prepare('SELECT sequence FROM batches ORDER BY sequence DESC LIMIT 1')
    .get();
  if (
    latest &&
    (typeof latest.sequence !== 'number' ||
      latest.sequence >= BATCH_SESSION_DEFAULTS.maxChannelRequests)
  )
    return sessionFail(SESSION_CODES.LIMIT);
  db.prepare(
    'INSERT INTO batches (batch,channel,base,phase) VALUES(?,?,?,?)',
  ).run(batchId, channelId, baseAtomic, PHASE.INTENT);
  const insert = db.prepare(
    'INSERT INTO lines (request,batch,digest,maximum) VALUES(?,?,?,?) ON CONFLICT(request) DO NOTHING',
  );
  for (const line of lines) {
    if (
      !insert.run(line.requestId, batchId, line.requestDigest, line.maxAtomic)
        .changes
    )
      invalid();
  }
  return true;
}
function declineClosed(db: DatabaseSync, id: string, proof: SessionSettlement) {
  const entry = byId(db, id);
  if (
    !entry ||
    entry.channelId !== proof.channelId ||
    entry.baseAtomic !== proof.chargedAtomic ||
    entry.started.length ||
    entry.results.some((row) => !row.unsent) ||
    (entry.phase !== PHASE.INTENT &&
      entry.phase !== PHASE.RESERVED &&
      entry.phase !== PHASE.READY)
  )
    return invalid();
  db.prepare('UPDATE batches SET phase=? WHERE batch=?').run(
    PHASE.DECLINED,
    id,
  );
}
function transition(
  db: DatabaseSync,
  batchId: string,
  phase: JournalPhase,
  cumulativeAtomic: string | null = null,
) {
  const entry = byId(db, batchId);
  if (!entry) return invalid();
  if (phase === PHASE.APPROVED && cumulativeAtomic !== cumulative(entry))
    invalid();
  if (entry.phase === phase) return false;
  if (phase === PHASE.RESERVED) {
    if (entry.phase === PHASE.DECLINED) invalid();
    if (entry.phase !== PHASE.INTENT) return false;
  } else if (phase === PHASE.DECLINED) {
    if (entry.phase !== PHASE.INTENT) invalid();
  } else if (phase === PHASE.APPROVED) {
    if (entry.phase === PHASE.ACKNOWLEDGED) return false;
    if (entry.phase !== PHASE.READY) invalid();
  } else if (phase === PHASE.ACKNOWLEDGED) {
    if (entry.phase !== PHASE.APPROVED) invalid();
  } else invalid();
  db.prepare(
    'UPDATE batches SET phase=?,cumulative=COALESCE(?,cumulative) WHERE batch=?',
  ).run(phase, cumulativeAtomic, batchId);
  return true;
}
function lineState(db: DatabaseSync, batchId: string, requestId: string) {
  controlHex(batchId, PAYMENT_SESSION.requestIdBytes);
  if (!uuid(requestId)) invalid();
  const row = db
    .prepare(
      'SELECT phase,started,unsent,input,output,charge,model,reason,maximum FROM lines l JOIN batches b ON b.batch=l.batch WHERE l.batch=? AND request=?',
    )
    .get(batchId, requestId);
  return row ?? invalid();
}
function findRequest(db: DatabaseSync, requestId: string) {
  if (!uuid(requestId)) invalid();
  return readEntry(
    db,
    db
      .prepare(
        'SELECT b.* FROM batches b JOIN lines l ON b.batch=l.batch WHERE request=?',
      )
      .get(requestId),
  );
}
function startAll(db: DatabaseSync, batchId: string) {
  const entry = byId(db, batchId);
  if (!entry) return invalid();
  if (entry.started.length || entry.results.length) return false;
  if (entry.phase !== PHASE.RESERVED) invalid();
  return (
    db.prepare('UPDATE lines SET started=1 WHERE batch=?').run(batchId)
      .changes === entry.lines.length || invalid()
  );
}
function recordMany(
  db: DatabaseSync,
  batchId: string,
  lines: readonly JournalResult[],
) {
  if (
    !lines.length ||
    lines.length > MERCHANT_BATCH.maxLines ||
    new Set(lines.map((line) => line.requestId)).size !== lines.length
  )
    invalid();
  let changed = false;
  for (const line of lines) {
    if (record(db, batchId, line)) changed = true;
  }
  return changed;
}
function start(db: DatabaseSync, batchId: string, requestId: string) {
  const row = lineState(db, batchId, requestId);
  if (row.started === 1 || row.unsent !== null) return false;
  if (row.phase !== PHASE.RESERVED) invalid();
  db.prepare('UPDATE lines SET started=1 WHERE request=?').run(requestId);
  return true;
}
function record(db: DatabaseSync, batchId: string, value: JournalResult) {
  const { requestId, input, output, chargedAtomic, unsent } = value;
  const row = lineState(db, batchId, requestId);
  validateResult(value, row.maximum);
  if (row.unsent !== null) {
    if (
      row.unsent !== Number(unsent) ||
      row.input !== input ||
      row.output !== output ||
      row.charge !== chargedAtomic ||
      row.model !== (value.model ?? null) ||
      row.reason !== (value.finishReason ?? null)
    )
      invalid();
    return false;
  }
  if (row.phase !== PHASE.RESERVED || (!unsent && row.started !== 1)) invalid();
  const cached = value.cachedInputTokens;
  db.prepare(
    'UPDATE lines SET unsent=?,input=?,output=?,charge=?,model=?,reason=?,cached_input=? WHERE request=?',
  ).run(
    Number(unsent),
    input,
    output,
    chargedAtomic,
    value.model ?? null,
    value.finishReason ?? null,
    !unsent &&
      cached !== undefined &&
      Number.isSafeInteger(cached) &&
      cached >= 0 &&
      cached <= input
      ? cached
      : null,
    requestId,
  );
  db.prepare(
    'UPDATE batches SET phase=? WHERE batch=? AND NOT EXISTS (SELECT 1 FROM lines WHERE batch=? AND unsent IS NULL)',
  ).run(PHASE.READY, batchId, batchId);
  return true;
}
function unsent(requestId: string): JournalResult {
  return { requestId, input: 0, output: 0, chargedAtomic: '0', unsent: true };
}
function measured({
  requestId,
  input,
  cachedInputTokens,
  output,
  chargedAtomic,
  model,
  finishReason,
}: InvoiceLine): JournalResult {
  return {
    requestId,
    input,
    cachedInputTokens,
    output,
    chargedAtomic,
    model,
    finishReason,
    unsent: false,
  };
}
export function openMerchantJournal(settings: JournalSettings) {
  const db = openStore(settings);
  const starts = writeQueue(db);
  const completions = writeQueue(db);
  return {
    begin: (intent: BatchManifest & { batchId?: string }) =>
      atomic(db, () => create(db, intent)),
    reserve: (id: string) =>
      atomic(db, () => transition(db, id, PHASE.RESERVED)),
    declineClosed: (id: string, proof: SessionSettlement) =>
      atomic(db, () => declineClosed(db, id, proof)),
    decline: (id: string) =>
      atomic(db, () => transition(db, id, PHASE.DECLINED)),
    start: (id: string, requestId: string) =>
      atomic(db, () => start(db, id, requestId)),
    startAsync: (id: string, requestId: string) =>
      starts.submit(() => start(db, id, requestId)),
    recordAsync: (id: string, line: InvoiceLine) => {
      const value = measured(line);
      return completions.submit(() => record(db, id, value));
    },
    unsentAsync: (id: string, requestId: string) =>
      completions.submit(() => record(db, id, unsent(requestId))),
    startAll: (id: string) => atomic(db, () => startAll(db, id)),
    recordMany: (id: string, results: readonly JournalResult[]) =>
      atomic(db, () => recordMany(db, id, results)),
    record: (id: string, line: InvoiceLine) =>
      atomic(db, () => record(db, id, measured(line))),
    unsent: (id: string, requestId: string) =>
      atomic(db, () => record(db, id, unsent(requestId))),
    approve: (id: string, total: string) =>
      atomic(db, () =>
        transition(db, id, PHASE.APPROVED, controlAtomic(total)),
      ),
    acknowledge: (id: string) =>
      atomic(db, () => transition(db, id, PHASE.ACKNOWLEDGED)),
    findRequest: (requestId: string) =>
      atomic(db, () => findRequest(db, requestId), false),
    get: (id: string) => atomic(db, () => byId(db, id), false),
    active: (channelId: string) =>
      atomic(db, () => active(db, channelId), false),
    close: () => {
      starts.cancel();
      completions.cancel();
      closeStore(db);
    },
  };
}
export type MerchantJournal = ReturnType<typeof openMerchantJournal>;
