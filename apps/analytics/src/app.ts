import { getTableName } from 'drizzle-orm';

import {
  EVENT,
  isReference,
  LIMIT,
  parseBatch,
  parseFacts,
} from '@gyblos/sdk-analytics';
import type { D1Database } from '@gyblos/worker/d1';
import { allowed, type RateLimiter } from '@gyblos/worker/rate-limit';

import { INGEST } from './constants';
import { arrival, validOrigin } from './landing';
import { project, prune, refresh } from './projections';
import { facts, intents, landings } from './schema';

export { readDashboard } from './dashboard';
export { refresh };
export { recordLanding } from './landing';

export interface Bindings {
  ANALYTICS_DB: D1Database;
  ANALYTICS_LIMITER: RateLimiter;
  REPORTS_ENABLED?: string;
  ANALYTICS_ENABLED?: string;
  ANALYTICS_ORIGIN?: string;
  LANDING_ORIGIN?: string;
  LANDING_ENABLED?: string;
}
export function closed() {
  return new Response(null, { status: INGEST.blocked });
}
const clicks = getTableName(intents);
const operations = getTableName(facts);
const insertIntent = `INSERT INTO ${clicks} (id,name,version,occurred,received,dimension,visit)
 VALUES (?,CASE WHEN EXISTS(SELECT 1 FROM analytics_forgotten WHERE reference=?) THEN NULL ELSE ? END,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=NULL
 WHERE name<>excluded.name OR version<>excluded.version OR occurred<>excluded.occurred OR dimension<>excluded.dimension OR visit IS NOT excluded.visit`;
const insertFact = `INSERT INTO ${operations} (name,operation,owner,version,occurred,received)
 SELECT json_extract(value,'$.name'),json_extract(value,'$.operation'),
 CASE WHEN EXISTS(SELECT 1 FROM analytics_forgotten WHERE reference=json_extract(value,'$.owner'))
 THEN NULL ELSE json_extract(value,'$.owner') END,json_extract(value,'$.version'),json_extract(value,'$.time'),?
 FROM json_each(?) WHERE 1 ON CONFLICT(name,operation) DO UPDATE SET owner=NULL
 WHERE owner<>excluded.owner OR version<>excluded.version OR occurred<>excluded.occurred`;

export async function receiveBrowser(
  bindings: Bindings,
  body: unknown,
  origin: unknown,
  consent: unknown,
  now: number,
  visit: unknown = null,
) {
  try {
    if (
      bindings.ANALYTICS_ENABLED !== INGEST.enabled ||
      consent !== true ||
      (visit !== null && !isReference(visit)) ||
      typeof body !== 'string' ||
      !validOrigin(bindings.ANALYTICS_ORIGIN, origin)
    )
      return false;
    if (!(await allowed(bindings.ANALYTICS_LIMITER, INGEST.browser)))
      return false;
    const items = parseBatch(body, now);
    if (!items || items.some((item) => item.id !== item.id.toLowerCase()))
      return false;
    const landingEnabled =
      bindings.LANDING_ENABLED === INGEST.enabled && !!bindings.LANDING_ORIGIN;
    const accepted = landingEnabled
      ? items
      : items.filter((item) => item.name !== EVENT.ARRIVAL);
    if (!accepted.length) return false;
    const statements = await Promise.all(
      accepted.map(async (item) => {
        if (item.name === EVENT.ARRIVAL) {
          if (!visit) throw Error('Missing visit');
          return arrival(bindings, item.properties.ticket, visit, now);
        }
        if (item.name === EVENT.RESPONSE && !visit)
          throw Error('Missing visit');
        const value =
          item.name === EVENT.RESPONSE
            ? JSON.stringify([
                item.properties.streamed,
                item.properties.outcome,
                item.properties.firstTextMs,
                item.properties.durationMs,
              ])
            : item.name === EVENT.LOGIN
              ? item.properties.provider
              : item.name === EVENT.COPY
                ? item.properties.language
                : item.properties.surface;
        return bindings.ANALYTICS_DB.prepare(insertIntent).bind(
          item.id,
          visit,
          item.name,
          item.version,
          item.time,
          now,
          value,
          visit,
        );
      }),
    );
    await bindings.ANALYTICS_DB.batch(statements);
    return true;
  } catch {
    return false;
  }
}
export function receiveFact(bindings: Bindings, body: unknown, now: number) {
  return accept(bindings, body, now, false);
}
export function receiveFacts(bindings: Bindings, body: unknown, now: number) {
  return accept(bindings, body, now, true);
}
async function accept(
  bindings: Bindings,
  body: unknown,
  now: number,
  bulk: boolean,
) {
  try {
    const bound = bulk ? LIMIT.bytes : INGEST.factBytes;
    if (
      bindings.ANALYTICS_ENABLED !== INGEST.enabled ||
      typeof body !== 'string' ||
      body.length > bound ||
      new TextEncoder().encode(body).length > bound ||
      !Number.isSafeInteger(now) ||
      now < 0
    )
      return false;
    if (!(await allowed(bindings.ANALYTICS_LIMITER, INGEST.server)))
      return false;
    const raw: unknown = JSON.parse(body);
    const items = parseFacts(bulk ? raw : [raw]);
    if (
      !items ||
      items.some(
        (item) =>
          item.time <= now - INGEST.retention ||
          item.time > now + INGEST.future ||
          !isReference(item.owner) ||
          !isReference(item.operation),
      )
    )
      return false;
    const db = bindings.ANALYTICS_DB;
    await db.batch([
      db.prepare(insertFact).bind(now, JSON.stringify(items)),
      ...project(db, items),
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function forget(
  bindings: Bindings,
  reference: unknown,
  now: number,
) {
  if (!isReference(reference) || !Number.isSafeInteger(now) || now < 0)
    return false;
  const db = bindings.ANALYTICS_DB;
  try {
    await db.batch([
      db
        .prepare(
          'INSERT INTO analytics_forgotten(reference,removed) VALUES(?,?) ON CONFLICT(reference) DO UPDATE SET removed=max(removed,excluded.removed)',
        )
        .bind(reference, now),
      db
        .prepare(
          'DELETE FROM analytics_landings WHERE visit=? OR visit IN (SELECT operation FROM analytics_facts WHERE owner=? AND name=?)',
        )
        .bind(reference, reference, EVENT.VISIT),
      db.prepare('DELETE FROM analytics_intents WHERE visit=?').bind(reference),
      db.prepare('DELETE FROM analytics_facts WHERE owner=?').bind(reference),
      db.prepare('DELETE FROM analytics_credits WHERE owner=?').bind(reference),
      db
        .prepare('DELETE FROM analytics_activity WHERE owner=?')
        .bind(reference),
      db
        .prepare(
          'DELETE FROM analytics_cohorts WHERE signup_day IN (SELECT signup_day FROM analytics_accounts WHERE owner=?)',
        )
        .bind(reference),
      db
        .prepare(
          'UPDATE analytics_pending SET due=0 WHERE signup_day IN (SELECT signup_day FROM analytics_accounts WHERE owner=?)',
        )
        .bind(reference),
      db
        .prepare('DELETE FROM analytics_accounts WHERE owner=?')
        .bind(reference),
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function expire(bindings: Bindings, now: number) {
  const db = bindings.ANALYTICS_DB;
  const results = await Promise.allSettled([
    expireRaw(db, now),
    db
      .prepare('DELETE FROM analytics_forgotten WHERE removed<=?')
      .bind(now - INGEST.retention - INGEST.future)
      .run(),
    db
      .prepare('DELETE FROM analytics_reads WHERE accessed<=?')
      .bind(now - INGEST.retention)
      .run(),
    prune(db, now),
  ]);
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
}
async function expireRaw(db: D1Database, now: number) {
  for (let page = 0; page < INGEST.pages; page++) {
    const results = await db.batch(
      [clicks, operations, getTableName(landings)].map((table) =>
        db
          .prepare(
            `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE received<=? ORDER BY received LIMIT ?)`,
          )
          .bind(now - INGEST.retention, INGEST.prune),
      ),
    );
    if (results.every((result) => result.meta.changes < INGEST.prune)) return;
  }
}
