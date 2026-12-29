import {
  deliverFacts,
  deliverRemoval,
  EVENT,
  LIMIT,
  VERSION,
} from '@gyblos/sdk-analytics';
import type { D1Database } from '@gyblos/worker/d1';

import { OBSERVATION, PRODUCT } from '../constants';
import { available } from './consent';
import { scope, sources, usage } from './product-sources';
import { expireSignals, refreshSignals } from './signals';
import { requestHistoryStart } from './store';
import type { GatewayEnv } from './types';

const candidates = sources.map(
  ([name, join, source, time, where]) =>
    `SELECT m.person,'${name}' name,${source} source,${time} occurred
 FROM product_members m JOIN user u ON u.id=m.owner ${join}
 WHERE ${scope} AND ${where} AND ${time}>=m.since AND ${time}>? AND ${time}<=?
 AND NOT EXISTS(SELECT 1 FROM product_deliveries d WHERE d.person=m.person AND d.name='${name}' AND d.source=${source})
 ORDER BY occurred,source LIMIT ?`,
);
const calls = `SELECT m.person,${usage.name} name,r.id source,${usage.time} occurred,r.started requestTime,r.rowid position
 FROM requests r INDEXED BY expiry CROSS JOIN product_members m ON m.owner=r.owner CROSS JOIN user u ON u.id=m.owner
 WHERE (r.started,r.rowid)>=(?,?) AND r.started<=? AND ${usage.valid} AND ${usage.time}>? AND ${usage.time}<=? AND ${scope}
 AND NOT EXISTS(SELECT 1 FROM product_deliveries d WHERE d.person=m.person AND d.name=${usage.name} AND d.source=r.id)
 ORDER BY r.started,r.rowid LIMIT ?`;
const limit = LIMIT.facts * PRODUCT.pages;
async function stage(db: D1Database, accounts: string, now: number) {
  const oldest = now - PRODUCT.retention;
  const cursor = (
    await db
      .prepare(
        'SELECT since,checked,position,scan_start FROM product_progress WHERE id=1',
      )
      .all()
  ).results[0];
  const checked = Number(cursor?.checked ?? 0);
  const saved = Number(cursor?.since ?? oldest);
  const nextRow = Number(cursor?.position ?? 0);
  const continuing =
    nextRow > 0 && saved >= oldest && saved <= now && checked <= now;
  const full =
    !continuing && (checked <= now - OBSERVATION.hour || checked > now);
  const from = continuing
    ? saved
    : full
      ? oldest
      : Math.max(oldest, Math.min(now - PRODUCT.overlap, saved));
  const scanStart = continuing
    ? Math.max(oldest, Number(cursor?.scan_start ?? oldest))
    : from;
  const pending = await db.batch([
    ...candidates.map((query) =>
      db.prepare(query).bind(accounts, oldest, now, limit + 1),
    ),
    db
      .prepare(calls)
      .bind(
        from,
        continuing ? nextRow : 0,
        now,
        oldest,
        now,
        accounts,
        limit + 1,
      ),
  ]);
  let since = now - PRODUCT.overlap;
  let position = 0;
  let more = false;
  const inserts = pending.flatMap((result) => {
    if (!result.results) throw Error('Product scan unavailable');
    const rows = result.results.slice(0, limit);
    const next = result.results[limit];
    if (next) {
      more = true;
      if (
        typeof next.requestTime === 'number' &&
        typeof next.position === 'number'
      ) {
        since = next.requestTime;
        position = next.position;
      }
    }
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
  return { scanStart, position, since, checked: full ? now : checked, more };
}
async function deliver(
  db: D1Database,
  writer: NonNullable<GatewayEnv['ANALYTICS_FACTS']>,
  accounts: string,
  now: number,
) {
  let more = false;
  for (let page = 0; page < PRODUCT.pages; page++) {
    const result = await db
      .prepare(
        `SELECT d.name,d.person AS owner,d.operation,d.occurred AS time
 FROM product_deliveries d JOIN product_members m ON d.person=m.person JOIN user u ON u.id=m.owner
 WHERE d.sent IS NULL AND d.occurred>? AND ${scope} ORDER BY d.attempted,d.occurred,d.operation LIMIT ?`,
      )
      .bind(now - PRODUCT.retention, accounts, LIMIT.facts + 1)
      .all();
    more = result.results.length > LIMIT.facts;
    const rows = result.results.slice(0, LIMIT.facts);
    if (!rows.length) break;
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
    if (!ok) return { accepted: false, more: true };
    if (!more) break;
  }
  return { accepted: true, more };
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
    ...expireSignals(db, now),
    db
      .prepare(
        `INSERT INTO product_progress(id,since,checked,gap)
 SELECT 1,0,0,? WHERE EXISTS(SELECT 1 FROM product_deliveries WHERE sent IS NULL AND occurred<=?)
 ON CONFLICT(id) DO UPDATE SET gap=excluded.gap`,
      )
      .bind(now, now - PRODUCT.retention),
    db
      .prepare('DELETE FROM product_withdrawals WHERE requested<=?')
      .bind(now - PRODUCT.retention),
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
  await processBacklog(bindings, now, false);
}
export function resumeProduct(bindings: GatewayEnv, now: number) {
  return processBacklog(bindings, now, true);
}
async function processBacklog(
  bindings: GatewayEnv,
  now: number,
  resumed: boolean,
) {
  const {
    DB: db,
    ANALYTICS_QUEUE: queue,
    ANALYTICS_ACCOUNTS: accounts,
    ANALYTICS_FACTS: writer,
  } = bindings;
  if (!available(bindings) || !accounts || !writer) return;
  const scan = await stage(db, accounts, now);
  const sent = await deliver(db, writer, accounts, now);
  if (!scan.position)
    await refreshSignals(bindings, accounts, now, scan.scanStart);
  await db
    .prepare(
      `INSERT INTO product_progress(id,since,checked,position,scan_start,scanned)
 VALUES(1,?,?,?,?,?)
 ON CONFLICT(id) DO UPDATE SET since=excluded.since,checked=excluded.checked,
 position=excluded.position,scan_start=excluded.scan_start,
 gap=CASE WHEN coalesce(scanned,nullif(product_progress.checked,0))<? THEN ? ELSE gap END,
 scanned=coalesce(excluded.scanned,scanned)`,
    )
    .bind(
      scan.since,
      scan.checked,
      scan.position,
      scan.position ? scan.scanStart : null,
      scan.more ? null : now,
      requestHistoryStart(now),
      now,
    )
    .run();
  if (!sent.accepted && resumed) throw Error('Analytics delivery incomplete');
  if (queue && (sent.more || scan.more)) {
    try {
      await queue.send(PRODUCT.resume);
    } catch {
      if (resumed) throw Error('Analytics delivery deferred');
    }
  }
}
