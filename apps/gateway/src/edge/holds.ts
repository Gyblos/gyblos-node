import { BUYER_API_KEY_STORAGE } from '@gyblos/node/constants';
import type { D1Database } from '@gyblos/worker/d1';

import {
  CREDIT_EVENT,
  ERRORS,
  LIMITS,
  MANAGED_POLICY,
  MANAGED_TRANSPORT,
  PLAYGROUND,
  PROVIDERS,
  STATUS,
} from '../constants';
import type { approvalFor } from '../managed-pricing';
import { problem, reject } from './http';
import { latestBalance, recordBalance } from './ledger';
import type { ManagedQuote } from './pool';
import { requestSlot, type Entry } from './store';
import type { Principal } from './types';

export type Evidence = ReturnType<typeof approvalFor> & { batchId?: string };
const hexRadix = 16;
const candidates =
  "SELECT key AS position, json_extract(value,'$.seller') AS node, json_extract(value,'$.capacity') AS capacity, json_extract(value,'$.transport') AS link FROM json_each(?)";
const last =
  'EXISTS (SELECT 1 FROM credit_reviews WHERE owner=?) AS frozen, (SELECT id FROM managed_calls WHERE operation=? AND owner=? AND key_id=?) AS previous, (SELECT seller FROM managed_calls WHERE id=?) AS selected, EXISTS (SELECT 1 FROM managed_calls WHERE seller IN (SELECT node FROM (' +
  candidates +
  ')) AND resolved IS NULL AND review<=?) AS blocked';
const qualified =
  '(?=? OR EXISTS (SELECT 1 FROM apikey k JOIN key_policy p ON p.id=k.id WHERE k.id=? AND k.reference_id=? AND k.enabled=1 AND p.revoked IS NULL AND p.managed=1))';
const allowed =
  '(SELECT count(*) FROM managed_calls WHERE seller=node AND resolved IS NULL)<capacity AND NOT EXISTS (SELECT 1 FROM managed_calls WHERE seller=node AND resolved IS NULL AND review<=?)';
const receiptRoom = `(link<>'${MANAGED_TRANSPORT.NATIVE}' OR (
  WITH pending AS (
    SELECT h.seq FROM managed_calls m LEFT JOIN credit_ledger h
      ON h.operation='${CREDIT_EVENT.HOLD}/'||m.id AND h.owner=m.owner
    WHERE m.seller=node AND m.transport=link AND m.resolved IS NULL
  ), completions AS (
    SELECT l.kind FROM credit_ledger l CROSS JOIN managed_calls m ON m.id=l.ref
    WHERE l.seq>(SELECT min(seq) FROM pending) AND l.kind IN ('${CREDIT_EVENT.CAPTURE}','${CREDIT_EVENT.RELEASE}')
      AND m.seller=node AND m.transport=link
    LIMIT ${2 * BUYER_API_KEY_STORAGE.MAX_RECEIPTS}
  )
  SELECT count(seq)=count(*) AND count(*)+coalesce((SELECT max(n) FROM (SELECT count(*) AS n FROM completions GROUP BY kind)),0)<${BUYER_API_KEY_STORAGE.MAX_RECEIPTS} FROM pending
))`;
const admission =
  'INSERT INTO managed_calls (id,operation,owner,key_id,seller,alias,model,transport,input_rate,cached_input_rate,output_rate,max_input,max_output,ceiling,created,review) SELECT ?,?,?,?,node,?,?,link,?,?,?,?,?,?,?,? FROM (' +
  latestBalance +
  '),(' +
  candidates +
  ') WHERE EXISTS (SELECT 1 FROM requests WHERE id=? AND owner=? AND key_id=?) AND available>=? AND NOT EXISTS (SELECT 1 FROM credit_reviews WHERE owner=?) AND ' +
  allowed +
  ' AND (SELECT count(*) FROM managed_calls WHERE owner=? AND resolved IS NULL AND review>?)<? AND ' +
  receiptRoom +
  ' AND ' +
  qualified +
  ' ORDER BY position LIMIT 1 ON CONFLICT(operation) DO NOTHING';

export function duplicateRequest(id: string) {
  const response = problem(ERRORS.DUPLICATE, STATUS.CONFLICT);
  response.headers.set('x-request-id', id);
  return response;
}
export async function operationId(request: Request, actor: Principal) {
  const token = request.headers.get(MANAGED_POLICY.idempotency);
  if (token === null) return crypto.randomUUID();
  if (!/^[!-~]+$/.test(token) || token.length > MANAGED_POLICY.maxKey)
    return reject();
  const input = new TextEncoder().encode(
    JSON.stringify([actor.owner, actor.keyId, token]),
  );
  const digest = await crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest), (value) =>
    value.toString(hexRadix).padStart(2, '0'),
  ).join('');
}
function reservation(
  db: D1Database,
  entry: Entry,
  operation: string,
  ceiling: number,
) {
  const { id, owner, started } = entry;
  return db
    .prepare(
      recordBalance +
        'SELECT ?,?,?,?,NULL,?,available-?,held+?,? FROM (' +
        latestBalance +
        ') WHERE EXISTS (SELECT 1 FROM managed_calls WHERE id=? AND resolved IS NULL AND owner=? AND operation=?)',
    )
    .bind(
      CREDIT_EVENT.HOLD + '/' + id,
      owner,
      CREDIT_EVENT.HOLD,
      id,
      ceiling,
      ceiling,
      ceiling,
      started,
      owner,
      owner,
      id,
      owner,
      operation,
    );
}
function routesIn(quote: ManagedQuote) {
  return JSON.stringify(
    quote.routes.map(({ seller, capacity, transport }) => ({
      seller,
      capacity,
      transport,
    })),
  );
}
function reserveCost(
  db: D1Database,
  actor: Principal,
  entry: Entry,
  operation: string,
  quote: ManagedQuote,
) {
  const { id, owner, started } = entry;
  const { ceiling, output } = quote;
  const price = quote.routes[0]?.price;
  if (!price) throw Error(ERRORS.CONFIG);
  const routes = routesIn(quote);
  const now = Date.now();
  return db.batch([
    requestSlot(db, actor, entry, PROVIDERS.MANAGED, price.alias, operation),
    db
      .prepare(admission)
      .bind(
        id,
        operation,
        owner,
        actor.keyId,
        price.alias,
        price.model,
        price.inputAtomicPerMtok,
        price.cachedInputAtomicPerMtok ?? null,
        price.outputAtomicPerMtok,
        price.maxInputTokens,
        output,
        ceiling,
        started,
        started + LIMITS.cliTimeout,
        owner,
        owner,
        routes,
        id,
        owner,
        actor.keyId,
        ceiling,
        owner,
        now,
        owner,
        now,
        LIMITS.parallel,
        actor.keyId,
        PLAYGROUND,
        actor.keyId,
        owner,
      ),
    reservation(db, entry, operation, ceiling),
    db
      .prepare(
        'SELECT available,' +
          last +
          ',' +
          qualified +
          ' AS enabled FROM (' +
          latestBalance +
          ')',
      )
      .bind(
        owner,
        operation,
        owner,
        actor.keyId,
        id,
        routes,
        now,
        actor.keyId,
        PLAYGROUND,
        actor.keyId,
        owner,
        owner,
        owner,
      ),
  ]);
}
export async function hold(
  db: D1Database,
  actor: Principal,
  entry: Entry,
  operation: string,
  quote: ManagedQuote,
) {
  const [slot, call, ledger, status] = await reserveCost(
    db,
    actor,
    entry,
    operation,
    quote,
  );
  const state = status?.results?.[0];
  if (!state || typeof state.available !== 'number') throw Error(ERRORS.FAILED);
  if (!slot?.meta.changes) {
    if (typeof state.previous !== 'string')
      return reject(ERRORS.RATE, STATUS.BUSY);
    return duplicateRequest(state.previous);
  }
  if (call?.meta.changes) {
    const route = quote.routes.find(
      (candidate) => candidate.seller === state.selected,
    );
    if (!route || !ledger?.meta.changes) throw Error(ERRORS.REVIEW);
    return route;
  }
  if (state.frozen === 1 || state.enabled !== 1)
    return problem(ERRORS.DENIED, STATUS.FORBIDDEN);
  if (state.available < quote.ceiling)
    return problem(ERRORS.CREDIT, STATUS.FUNDS);
  return state.blocked === 1
    ? problem(ERRORS.REVIEW, STATUS.DOWN)
    : problem(ERRORS.RATE, STATUS.BUSY);
}

export async function resolveHold(
  db: D1Database,
  entry: Entry,
  evidence: Evidence | null,
) {
  const { id, owner } = entry;
  const now = Date.now();
  const kind = evidence ? CREDIT_EVENT.CAPTURE : CREDIT_EVENT.RELEASE;
  const cost = evidence?.costMicros ?? 0;
  if (!Number.isSafeInteger(cost) || cost < 0) throw Error(ERRORS.FAILED);
  const proof = evidence?.approvedAtomic ?? null;
  const cumulative = evidence?.cumulativeAtomic ?? null;
  const batch = evidence?.batchId ?? null;
  const [updated, ledger, existing] = await db.batch([
    db
      .prepare(
        'UPDATE managed_calls SET resolved=?,cost=?,input=?,cached_input=?,output=?,approved=?,cumulative=?,deposit=?,batch_id=? WHERE id=? AND owner=? AND resolved IS NULL AND ceiling>=? AND EXISTS (SELECT 1 FROM credit_ledger WHERE operation=? AND owner=?)',
      )
      .bind(
        now,
        cost,
        evidence?.input ?? null,
        evidence?.cachedInputTokens ?? null,
        evidence?.output ?? null,
        proof,
        cumulative,
        evidence?.depositAtomic ?? null,
        batch,
        id,
        owner,
        cost,
        CREDIT_EVENT.HOLD + '/' + id,
        owner,
      ),
    db
      .prepare(
        recordBalance +
          'SELECT ?,?,?,?,NULL,CASE WHEN approved IS NULL THEN ceiling ELSE cost END,available+ceiling-cost,held-ceiling,? FROM managed_calls,(' +
          latestBalance +
          ') WHERE id=? AND owner=? AND resolved IS NOT NULL AND held>=ceiling AND cost=? AND approved IS ? AND cumulative IS ? AND batch_id IS ? ON CONFLICT(operation) DO NOTHING',
      )
      .bind(
        'end/' + id,
        owner,
        kind,
        id,
        now,
        owner,
        owner,
        id,
        owner,
        cost,
        proof,
        cumulative,
        batch,
      ),
    db
      .prepare(
        'SELECT l.kind FROM managed_calls m JOIN credit_ledger l ON l.operation=? AND l.owner=m.owner WHERE m.id=? AND m.owner=? AND m.cost=? AND m.approved IS ? AND m.cumulative IS ? AND m.batch_id IS ? AND m.input IS ? AND m.cached_input IS ? AND m.output IS ? AND m.deposit IS ?',
      )
      .bind(
        'end/' + id,
        id,
        owner,
        cost,
        proof,
        cumulative,
        batch,
        evidence?.input ?? null,
        evidence?.cachedInputTokens ?? null,
        evidence?.output ?? null,
        evidence?.depositAtomic ?? null,
      ),
  ]);
  if (
    (updated?.meta.changes && !ledger?.meta.changes) ||
    existing?.results?.[0]?.kind !== kind
  )
    throw Error(ERRORS.REVIEW);
}
export async function markReview(db: D1Database, { id, owner }: Entry) {
  await db
    .prepare(
      'UPDATE managed_calls SET review=? WHERE id=? AND owner=? AND resolved IS NULL',
    )
    .bind(Date.now(), id, owner)
    .run();
}
