import type { D1Database, D1Row } from '@gyblos/worker/d1';

import {
  CREDIT_EVENT,
  CREDITS,
  ERRORS,
  LIMITS,
  METHODS,
  STATUS,
  type Method,
} from '../constants';
import { reject } from './http';
import type { GatewayEnv } from './types';

export interface Order {
  id: string;
  owner: string;
  cents: number;
  method: Method;
  created: number;
  checkout: string | null;
  reference: string | null;
  recipient: string | null;
  credited: boolean;
}
function nullable(value: unknown) {
  if (value === null || typeof value === 'string') return value;
  throw Error(ERRORS.CONFIG);
}
function decodeOrder(row: D1Row): Order {
  const {
    id,
    owner,
    cents,
    method,
    created,
    checkout,
    reference,
    recipient,
    credited,
  } = row;
  if (
    typeof id !== 'string' ||
    typeof owner !== 'string' ||
    typeof cents !== 'number' ||
    typeof created !== 'number' ||
    (method !== METHODS.CARD && method !== METHODS.USDC)
  )
    throw Error(ERRORS.CONFIG);
  return {
    id,
    owner,
    cents,
    method,
    created,
    checkout: nullable(checkout),
    reference: nullable(reference),
    recipient: nullable(recipient),
    credited: credited === 1,
  };
}
export const topupPrefix = CREDIT_EVENT.TOPUP + '/';
const credited =
  'EXISTS (SELECT 1 FROM credit_ledger l WHERE l.operation=? || o.id AND l.owner=o.owner)';
export async function findOrder(db: D1Database, id: string, owner?: string) {
  const row = (
    await db
      .prepare(
        `SELECT o.*, ` +
          credited +
          ` AS credited FROM credit_orders o WHERE id=? AND (? IS NULL OR owner=?)`,
      )
      .bind(topupPrefix, id, owner ?? null, owner ?? null)
      .all()
  ).results[0];
  return row ? decodeOrder(row) : undefined;
}
const cardSpent =
  "(SELECT COALESCE(sum(cents),0) FROM credit_orders WHERE owner=? AND method='card' AND created>?)";
const settled = '(SELECT created_at FROM user WHERE id=?)<=?';
function cardWindow(owner: string, now: number) {
  return {
    spent: [owner, now - LIMITS.day - CREDITS.checkoutLife],
    settled: [owner, now - CREDITS.newDays * LIMITS.day],
  };
}
function cardAllowance(db: D1Database, owner: string, now: number) {
  const window = cardWindow(owner, now);
  return db
    .prepare(
      'SELECT CASE WHEN ' +
        settled +
        ' THEN NULL ELSE max(0,?-' +
        cardSpent +
        ') END AS cents',
    )
    .bind(...window.settled, CREDITS.newCardCents, ...window.spent);
}
export async function openOrder(
  db: D1Database,
  input: Pick<
    Order,
    'id' | 'owner' | 'method' | 'cents' | 'reference' | 'recipient'
  >,
) {
  const { id, owner, method, cents, reference, recipient } = input;
  const now = Date.now();
  const window = cardWindow(owner, now);
  await db
    .prepare(
      'INSERT INTO credit_orders (id,owner,method,cents,created,reference,recipient) SELECT ?,?,?,?,?,?,? WHERE (SELECT count(*) FROM credit_orders WHERE owner=? AND created>?)<? AND NOT EXISTS (SELECT 1 FROM credit_reviews WHERE owner=?) AND (?<>? OR ' +
        settled +
        ' OR ?+' +
        cardSpent +
        '<=?) ON CONFLICT(id) DO NOTHING',
    )
    .bind(
      id,
      owner,
      method,
      cents,
      now,
      reference,
      recipient,
      owner,
      now - LIMITS.day,
      CREDITS.ordersPerDay,
      owner,
      method,
      METHODS.CARD,
      ...window.settled,
      cents,
      ...window.spent,
      CREDITS.newCardCents,
    )
    .run();
  const row = await findOrder(db, id);
  if (!row) {
    if (await frozen(db, owner)) return reject(ERRORS.DENIED, STATUS.FORBIDDEN);
    const left = (await cardAllowance(db, owner, now).all()).results[0]?.cents;
    return reject(
      method === METHODS.CARD && typeof left === 'number' && cents > left
        ? ERRORS.CARD_LIMIT
        : ERRORS.RATE,
      STATUS.BUSY,
    );
  }
  if (
    row.owner !== owner ||
    row.method !== method ||
    row.cents !== cents ||
    row.recipient !== recipient
  )
    return reject();
  if (await frozen(db, owner)) return reject(ERRORS.DENIED, STATUS.FORBIDDEN);
  return row;
}

export const latestBalance =
  'SELECT COALESCE((SELECT available FROM credit_ledger WHERE owner=? ORDER BY seq DESC LIMIT 1),0) AS available,COALESCE((SELECT held FROM credit_ledger WHERE owner=? ORDER BY seq DESC LIMIT 1),0) AS held';
export const recordBalance =
  'INSERT INTO credit_ledger (operation,owner,kind,ref,proof,amount,available,held,created) ';
export async function creditOrder(db: D1Database, order: Order, proof: string) {
  const { owner, id, method, cents } = order;
  const amount = cents * CREDITS.microsPerCent;
  const op = topupPrefix + id;
  const evidence = method + '/' + proof;
  const [, , result] = await db.batch([
    db
      .prepare(
        recordBalance +
          'SELECT ?,?,?,?,?,?,available+?,held,? FROM (' +
          latestBalance +
          ') WHERE available + held <= ? ON CONFLICT DO NOTHING',
      )
      .bind(
        op,
        owner,
        CREDIT_EVENT.TOPUP,
        id,
        evidence,
        amount,
        amount,
        Date.now(),
        owner,
        owner,
        Number.MAX_SAFE_INTEGER - amount,
      ),
    db
      .prepare(
        'UPDATE credit_reviews SET owner=? WHERE proof=? AND EXISTS (SELECT 1 FROM credit_ledger WHERE operation=? AND proof=?)',
      )
      .bind(owner, evidence, op, evidence),
    db
      .prepare(
        'SELECT seq FROM credit_ledger WHERE operation=? AND proof=? AND owner=?',
      )
      .bind(op, evidence, owner),
  ]);
  return !!result?.results?.length;
}
export async function flagPayment(db: D1Database, intent: string) {
  const proof = METHODS.CARD + '/' + intent;
  await db
    .prepare(
      'INSERT INTO credit_reviews (proof,owner,created) VALUES (?,(SELECT owner FROM credit_ledger WHERE proof=?),?) ON CONFLICT(proof) DO NOTHING',
    )
    .bind(proof, proof, Date.now())
    .run();
}
async function frozen(db: D1Database, owner: string) {
  return !!(
    await db
      .prepare('SELECT 1 FROM credit_reviews WHERE owner=? LIMIT 1')
      .bind(owner)
      .all()
  ).results.length;
}
export async function creditSummary({ DB }: GatewayEnv, owner: string) {
  const [balances, issues, orders, entries, card] = await DB.batch([
    DB.prepare(latestBalance).bind(owner, owner),
    DB.prepare('SELECT 1 FROM credit_reviews WHERE owner=? LIMIT 1').bind(
      owner,
    ),
    DB.prepare(
      'SELECT o.id,o.method,o.created,o.cents,' +
        credited +
        ' AS credited FROM credit_orders o WHERE owner=? ORDER BY created DESC LIMIT ?',
    ).bind(topupPrefix, owner, CREDITS.history),
    DB.prepare(
      'SELECT kind,ref,amount AS amountMicros,available AS availableMicros,held AS heldMicros,created FROM credit_ledger WHERE owner=? ORDER BY seq DESC LIMIT ?',
    ).bind(owner, CREDITS.history),
    cardAllowance(DB, owner, Date.now()),
  ]);
  const balance = balances?.results?.[0];
  if (!balance) throw Error(ERRORS.FAILED);
  return {
    availableMicros: balance.available,
    heldMicros: balance.held,
    frozen: !!issues?.results?.length,
    cardCents: card?.results?.[0]?.cents ?? null,
    orders: (orders?.results ?? []).map((row) => ({
      ...row,
      credited: row.credited === 1,
    })),
    entries: entries?.results ?? [],
  };
}
export async function unpaidOrders(
  db: D1Database,
  method: Method,
  now: number,
) {
  const day = now - LIMITS.day;
  const cutoff =
    method === METHODS.USDC ? now - LIMITS.month * LIMITS.day : day;
  const { results } = await db
    .prepare(
      'UPDATE credit_orders SET checked=? WHERE id IN (' +
        'SELECT o.id FROM credit_orders o WHERE o.method=? AND o.created>? AND (o.checked IS NULL OR o.checked < CASE WHEN o.created>? THEN ? ELSE ? END) ' +
        'AND (o.checkout IS NOT NULL OR o.reference IS NOT NULL) AND NOT ' +
        credited +
        ' ORDER BY ROW_NUMBER() OVER (PARTITION BY o.owner ORDER BY o.checked, o.created), o.checked, o.created LIMIT ?) RETURNING *, 0 AS credited',
    )
    .bind(
      now,
      method,
      cutoff,
      day,
      now - CREDITS.checkDelay,
      day,
      topupPrefix,
      CREDITS.checkBatch,
    )
    .all();
  return results.map(decodeOrder);
}
