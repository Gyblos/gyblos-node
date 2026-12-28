import {
  deliverFacts,
  deliverRemoval,
  EVENT,
  LIMIT,
  VERSION,
} from '@gyblos/sdk-analytics';
import type { D1Database } from '@gyblos/worker/d1';

import {
  CREDIT_EVENT,
  CREDITS,
  PLAYGROUND,
  PRODUCT,
  RESULT,
} from '../constants';
import { available } from './consent';
import { topupPrefix } from './ledger';
import type { GatewayEnv } from './types';

const sources = [
  [
    EVENT.VISIT,
    'JOIN product_visits v ON v.person=m.person',
    'v.visit',
    'max(m.since,v.started)',
    '1',
  ],
  [EVENT.SIGNUP, '', 'u.id', 'u.created_at', '1'],
  [
    EVENT.SESSION,
    'JOIN session s ON s.user_id=u.id',
    's.id',
    's.created_at',
    '1',
  ],
  [
    EVENT.KEY,
    'JOIN apikey k ON k.reference_id=u.id JOIN key_policy p ON p.id=k.id',
    'k.id',
    'k.created_at',
    '1',
  ],
  [
    EVENT.REVOKED,
    'JOIN apikey k ON k.reference_id=u.id JOIN key_policy p ON p.id=k.id',
    'k.id',
    'p.revoked',
    '1',
  ],
  [
    EVENT.ORDER,
    'JOIN credit_orders o ON o.owner=u.id',
    'o.id',
    'o.created',
    '1',
  ],
  [
    EVENT.CREDIT,
    'JOIN credit_ledger l ON l.owner=u.id JOIN credit_orders o ON o.owner=l.owner AND o.id=l.ref',
    'l.ref',
    'l.created',
    `l.kind='${CREDIT_EVENT.TOPUP}' AND l.operation='${topupPrefix}' || o.id AND l.proof IS NOT NULL AND l.amount=o.cents*${CREDITS.microsPerCent}`,
  ],
  [
    EVENT.EXTERNAL,
    'JOIN requests r ON r.owner=u.id',
    'r.id',
    'r.started+r.latency',
    `r.started>=m.since AND r.latency>=0 AND r.status='${RESULT.OK}' AND r.key_id<>'${PLAYGROUND}'`,
  ],
  [
    EVENT.PLAYED,
    'JOIN requests r ON r.owner=u.id',
    'r.id',
    'r.started+r.latency',
    `r.started>=m.since AND r.latency>=0 AND r.status='${RESULT.OK}' AND r.key_id='${PLAYGROUND}'`,
  ],
] as const;
const scope = "u.name IN (SELECT value FROM json_each(?) WHERE type='text')";
const candidates = sources.map(
  ([name, join, source, time, where]) =>
    `SELECT m.person,'${name}' name,${source} source,${time} occurred
 FROM product_members m JOIN user u ON u.id=m.owner ${join}
 WHERE ${scope} AND ${where} AND ${time}>=m.since AND ${time}>? AND ${time}<=?
 AND NOT EXISTS(SELECT 1 FROM product_deliveries d WHERE d.person=m.person AND d.name='${name}' AND d.source=${source})
 ORDER BY occurred,source LIMIT ?`,
);
const limit = LIMIT.facts * PRODUCT.pages;
async function stage(db: D1Database, accounts: string, now: number) {
  const pending = await db.batch(
    candidates.map((query) =>
      db.prepare(query).bind(accounts, now - PRODUCT.retention, now, limit),
    ),
  );
  const inserts = pending.flatMap((result) => {
    const rows = result.results ?? [];
    if (!rows.length) return [];
    const input = rows.map((item) => ({
      ...item,
      operation: item.name === EVENT.VISIT ? item.source : crypto.randomUUID(),
    }));
    return [
      db
        .prepare(
          `INSERT OR IGNORE INTO product_deliveries(person,name,source,occurred,operation)
 SELECT m.person,json_extract(item.value,'$.name'),json_extract(item.value,'$.source'),
 json_extract(item.value,'$.occurred'),json_extract(item.value,'$.operation')
 FROM json_each(?) item JOIN product_members m ON m.person=json_extract(item.value,'$.person')`,
        )
        .bind(JSON.stringify(input)),
    ];
  });
  if (inserts.length) await db.batch(inserts);
}
async function deliver(
  db: D1Database,
  writer: NonNullable<GatewayEnv['ANALYTICS_FACTS']>,
  accounts: string,
  now: number,
) {
  const result = await db
    .prepare(
      `SELECT d.name,d.person AS owner,d.operation,d.occurred AS time
 FROM product_deliveries d JOIN product_members m ON d.person=m.person JOIN user u ON u.id=m.owner
 WHERE d.sent IS NULL AND d.occurred>? AND ${scope} ORDER BY d.attempted,d.occurred,d.operation LIMIT ?`,
    )
    .bind(now - PRODUCT.retention, accounts, limit)
    .all();
  const queue = result.results;
  while (queue.length) {
    const rows = queue.splice(0, LIMIT.facts);
    const ok = await deliverFacts(
      rows.map((row) => ({ ...row, version: VERSION })),
      (body) => writer.submitBatch(body),
    );
    const operations = rows.flatMap((row) =>
      typeof row.operation === 'string' ? [row.operation] : [],
    );
    await db
      .prepare(
        `UPDATE product_deliveries SET attempted=?,sent=? WHERE sent IS NULL AND operation IN (${operations.map(() => '?').join(',')})`,
      )
      .bind(now, ok ? now : null, ...operations)
      .run();
    if (!ok) return;
  }
}
async function retire(
  db: D1Database,
  writer: NonNullable<GatewayEnv['ANALYTICS_FACTS']>,
) {
  const removals = await db
    .prepare(
      'SELECT reference FROM product_removals ORDER BY requested LIMIT ?',
    )
    .bind(PRODUCT.erase)
    .all();
  await Promise.allSettled(
    removals.results.map(async ({ reference }) => {
      if (
        typeof reference === 'string' &&
        (await deliverRemoval(reference, (ref) => writer.forget(ref)))
      )
        await db
          .prepare('DELETE FROM product_removals WHERE reference=?')
          .bind(reference)
          .run();
    }),
  );
}
export async function syncProduct(bindings: GatewayEnv, now: number) {
  const db = bindings.DB;
  const writer = bindings.ANALYTICS_FACTS;
  if (!writer) return;
  await retire(db, writer);
  await db.batch([
    db
      .prepare('DELETE FROM product_logins WHERE started<=?')
      .bind(now - PRODUCT.retention),
    db
      .prepare(
        "UPDATE product_visits SET token='expired-' || visit WHERE started<=? AND person IS NOT NULL AND token NOT LIKE 'expired-%'",
      )
      .bind(now - PRODUCT.retention),
    db
      .prepare(
        'DELETE FROM product_visits WHERE (person IS NULL AND started<=?) OR started<=?',
      )
      .bind(now - PRODUCT.retention, now - PRODUCT.retention * 2 - LIMIT.skew),
    db
      .prepare('DELETE FROM product_deliveries WHERE occurred<=?')
      .bind(now - PRODUCT.retention),
  ]);
  const accounts = bindings.ANALYTICS_ACCOUNTS;
  if (!available(bindings) || !accounts) return;
  await stage(db, accounts, now);
  await deliver(db, writer, accounts, now);
}
